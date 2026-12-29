import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { and, desc, eq, isNull, lt } from 'drizzle-orm';
import { MAX_HEADER_SIZE } from './cookie-guard';
import { getDb } from './db';
import { labPorts } from './db/schema';
import { LAB_SESSION_TTL_MS } from './lab-ticket';
import { log } from './log';

// LAN 실습 포트 — 자리(lab)마다 포트 하나 = 출처 하나(http://<IP>:<포트>). 실습 프록시(./lab-proxy.ts)가 쓴다.
// - 포트는 "붙어 있고 앉아 있는" 자리만. 착석이 끝나면 바로, 앉은 채 연결이 떨어지면 잠시(releaseDelayMs, 기본 60초) 뒤 닫는다.
// - 출처를 자리끼리 다시 쓰지 않는다: 브라우저는 출처마다 상태(실습 쿠키 12시간·서비스 워커·localStorage·열린 탭)를 들고 있다.
//   포트 P 를 자리 X 가 쓰다 놓은 뒤 자리 Y 에 주면, 강사 브라우저에 남은 X 의 탭·서비스 워커가 Y 와 같은 출처가 되어
//   강사의 Y 실습 쿠키로 Y 의 IDE(터미널 포함)를 부를 수 있다. 그래서 포트 장부(DB lab_ports — 재시작해도 남는다, 쿠키 서명 비밀도 남으므로)에
//   마지막 자리를 적어 두고, 놓은 뒤 LAN_PORT_HOLD_MS(= 실습 쿠키 수명) 동안은 그 자리만 다시 받는다. 같은 자리는 늘 예전 포트를 먼저 받는다.
//   범위의 포트가 모두 붙잡혀 있으면 그 자리는 포트를 받지 못한다(오류 로그 — 범위를 넓히라는 안내). 다른 자리의 포트를 빼앗지 않는다.

export const LAN_RELEASE_DELAY_MS = 60_000;
/** 놓은 포트를 다른 자리에 주지 않는 시간 — 실습 쿠키 수명과 같다 */
export const LAN_PORT_HOLD_MS = LAB_SESSION_TTL_MS;
const MAX_BIND_ATTEMPTS = 20;

/** 포트 장부(기본 DB) — 테스트에서 바꿀 수 있다 */
export interface LanPortLedger {
  /** 이 자리가 마지막으로 쓴 포트들(최근 것 먼저) */
  portsOf(labId: string): number[];
  /** 포트 주인과 놓은 시각(null = 쓰는 중). 기록 없으면 undefined */
  ownerOf(port: number): { labId: string; releasedAt: number | null } | undefined;
  claim(port: number, labId: string, now: number): void;
  release(port: number, now: number): void;
  /** 서버 시작: 쓰는 중으로 남은 것(지난 프로세스)을 지금 놓은 것으로, 붙잡을 필요 없는 오래된 기록은 지운다 */
  startup(now: number): void;
}

export const dbLanPortLedger: LanPortLedger = {
  portsOf(labId) {
    return getDb()
      .select({ port: labPorts.port })
      .from(labPorts)
      .where(eq(labPorts.labId, labId))
      .orderBy(desc(labPorts.claimedAt))
      .all()
      .map((r) => r.port);
  },
  ownerOf(port) {
    return getDb().select({ labId: labPorts.labId, releasedAt: labPorts.releasedAt }).from(labPorts).where(eq(labPorts.port, port)).get();
  },
  claim(port, labId, now) {
    getDb()
      .insert(labPorts)
      .values({ port, labId, claimedAt: now, releasedAt: null })
      .onConflictDoUpdate({ target: labPorts.port, set: { labId, claimedAt: now, releasedAt: null } })
      .run();
  },
  release(port, now) {
    getDb().update(labPorts).set({ releasedAt: now }).where(and(eq(labPorts.port, port), isNull(labPorts.releasedAt))).run();
  },
  startup(now) {
    const db = getDb();
    db.update(labPorts).set({ releasedAt: now }).where(isNull(labPorts.releasedAt)).run();
    db.delete(labPorts)
      .where(lt(labPorts.releasedAt, now - LAN_PORT_HOLD_MS))
      .run();
  },
};

/** 포트 주인(실습 프록시)이 해 줄 일 */
export interface LanPortsHost {
  handleRequest(labId: string, req: IncomingMessage, res: ServerResponse): void;
  handleUpgrade(labId: string, req: IncomingMessage, socket: Duplex, head: Buffer): void;
  isOnline(labId: string): boolean;
  isSeated(labId: string): boolean;
  /** cfg 를 다시 보낸다(실습 출처가 바뀜) */
  refreshConfig(labId: string): void;
  /** 출처가 바뀜(열림·닫힘·옮김) — 대시보드·실습 칸 */
  originChanged(labId: string): void;
}

export interface LanPortsOptions {
  bindHost?: string;
  releaseDelayMs?: number;
  now?: () => number;
  ledger?: LanPortLedger;
}

type PortEntry = { port: number; server: Server; listening: Promise<boolean>; releaseTimer?: NodeJS.Timeout };

export class LanPorts {
  private readonly ports = new Map<string, PortEntry>();
  private readonly portsInUse = new Set<number>();
  private readonly now: () => number;
  private readonly ledger: LanPortLedger;
  private closed = false;

  constructor(
    private readonly range: { from: number; to: number },
    private readonly host: LanPortsHost,
    private readonly opts: LanPortsOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.ledger = opts.ledger ?? dbLanPortLedger;
    try {
      this.ledger.startup(this.now());
    } catch (e) {
      log.error('[lab] 포트 장부', { err: e });
    }
  }

  /** 자리의 실습 포트(없으면 null) */
  portOf(labId: string): number | null {
    return this.ports.get(labId)?.port ?? null;
  }

  /** 포트 바인드가 끝날 때까지(테스트·진단). 바인드하지 못했으면 null. */
  async ready(labId: string): Promise<number | null> {
    const e = this.ports.get(labId);
    if (!e) return null;
    const ok = await e.listening;
    // 쓰이는 포트라 다른 포트로 옮기는 중이면 옮긴 것을 기다린다
    return ok && this.ports.get(labId) === e ? e.port : this.ready(labId);
  }

  // 포트는 "붙어 있고 앉아 있는" 자리만
  onPresence(labId: string, online: boolean): void {
    if (this.closed) return;
    const entry = this.ports.get(labId);
    if (online) {
      if (entry?.releaseTimer) {
        clearTimeout(entry.releaseTimer);
        entry.releaseTimer = undefined;
      }
      // 붙음 알림은 cfg 보다 먼저 온다 — 여기서 잡은 포트가 첫 cfg 에 실린다(다시 알릴 필요 없음)
      if (!entry && this.host.isSeated(labId)) this.bind(labId, new Set(), 0, false);
      return;
    }
    if (!entry || entry.releaseTimer) return;
    // 앉은 채 떨어짐: 교체(떨어짐→붙음이 같은 틱)·잠깐 끊김이면 같은 포트를 그대로 쓴다
    entry.releaseTimer = setTimeout(() => {
      entry.releaseTimer = undefined;
      if (this.ports.get(labId) === entry && !this.host.isOnline(labId)) this.release(labId, entry);
    }, this.opts.releaseDelayMs ?? LAN_RELEASE_DELAY_MS);
    entry.releaseTimer.unref?.();
  }

  // 착석 시작 → (붙어 있으면) 포트를 열고 cfg 로 알린다. 착석 끝 → 바로 닫고 cfg(labOrigin 없음)로 알린다.
  onSeat(labId: string, seated: boolean): void {
    if (this.closed) return;
    const entry = this.ports.get(labId);
    if (seated) {
      if (!entry && this.host.isOnline(labId)) this.bind(labId, new Set(), 0, true);
      return;
    }
    if (!entry) return;
    this.release(labId, entry);
    this.host.refreshConfig(labId);
  }

  // 이 자리가 받을 수 있는 포트인가: 지금 이 프로세스가 안 쓰고, 장부상 주인이 없거나 이 자리거나, 놓은 지 LAN_PORT_HOLD_MS 가 지났다
  private free(port: number, labId: string, skip: Set<number>, now: number): boolean {
    if (this.portsInUse.has(port) || skip.has(port)) return false;
    const o = this.ledger.ownerOf(port);
    return !o || o.labId === labId || (o.releasedAt !== null && now - o.releasedAt >= LAN_PORT_HOLD_MS);
  }

  // 예전 포트 먼저, 없으면 labId 해시에서 시작해 받을 수 있는 포트. 모두 붙잡혀 있으면 null.
  private pickPort(labId: string, skip: Set<number>): number | null {
    const { from, to } = this.range;
    const now = this.now();
    for (const p of this.ledger.portsOf(labId)) if (p >= from && p <= to && this.free(p, labId, skip, now)) return p;
    const size = to - from + 1;
    const start = createHash('sha256').update(labId).digest().readUInt32BE(0) % size;
    for (let i = 0; i < size; i++) {
      const p = from + ((start + i) % size);
      if (this.free(p, labId, skip, now)) return p;
    }
    return null;
  }

  // announce: 열리면 cfg 를 다시 보낸다(착석으로 연 포트, 다른 포트로 옮긴 경우)
  private bind(labId: string, skip: Set<number>, attempt: number, announce: boolean): void {
    let port: number | null;
    try {
      port = this.pickPort(labId, skip);
    } catch (e) {
      return void log.error(`[lab] 자리 ${labId} 의 실습 포트를 고르지 못했어요`, { err: e });
    }
    if (port === null)
      return void log.error(
        `[lab] 실습 포트가 모자라요 — 범위 ${this.range.from}-${this.range.to} 의 포트가 모두 쓰이거나 다른 자리 몫으로 붙잡혀 있어요(놓은 뒤 ${LAN_PORT_HOLD_MS / 3_600_000}시간). ` +
          `자리 ${labId} 를 열 수 없어요 — AXLAB_LAB_PORT_RANGE 를 넓혀 주세요`,
      );
    const server = createServer({ maxHeaderSize: MAX_HEADER_SIZE }, (req, res) => this.host.handleRequest(labId, req, res));
    server.on('upgrade', (req, socket, head) => this.host.handleUpgrade(labId, req, socket, head));
    let resolveListening!: (ok: boolean) => void;
    const entry: PortEntry = { port, server, listening: new Promise<boolean>((r) => (resolveListening = r)) };
    let bound = false;
    server.once('listening', () => {
      bound = true;
      try {
        this.ledger.claim(port, labId, this.now());
      } catch (e) {
        log.error('[lab] 포트 장부', { err: e });
      }
      // 붙을 때 고른 첫 포트는 cfg 로 이미 알렸다 — 착석으로 열었거나 다른 포트로 옮겼으면 다시 알린다
      if (announce || attempt > 0) this.host.refreshConfig(labId);
      resolveListening(true);
      if (!this.closed) this.host.originChanged(labId);
    });
    server.on('error', (e: NodeJS.ErrnoException) => {
      if (bound) return void log.error(`[lab] 자리 ${labId} 실습 포트 ${port} 오류`, { err: e });
      if (this.ports.get(labId) === entry) {
        this.ports.delete(labId);
        this.portsInUse.delete(port);
      }
      skip.add(port);
      resolveListening(false);
      if (this.closed || !this.host.isOnline(labId)) return;
      if (attempt + 1 >= MAX_BIND_ATTEMPTS) return void log.error(`[lab] 자리 ${labId} 의 실습 포트를 열지 못했어요(${e.code ?? e.message})`);
      this.bind(labId, skip, attempt + 1, announce);
    });
    this.ports.set(labId, entry);
    this.portsInUse.add(port);
    server.listen(port, this.opts.bindHost ?? '0.0.0.0');
  }

  private release(labId: string, entry: PortEntry): void {
    clearTimeout(entry.releaseTimer);
    this.ports.delete(labId);
    this.portsInUse.delete(entry.port);
    try {
      this.ledger.release(entry.port, this.now());
    } catch (e) {
      log.error('[lab] 포트 장부', { err: e });
    }
    entry.server.close(() => {});
    entry.server.closeAllConnections();
    if (!this.closed) this.host.originChanged(labId);
  }

  close(): void {
    this.closed = true;
    for (const [labId, e] of [...this.ports]) this.release(labId, e);
  }
}
