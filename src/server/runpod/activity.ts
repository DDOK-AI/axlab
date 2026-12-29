// 파드 활동 폴링(유휴 정지의 근거). 1분마다 켜진(running) 파드의 공개 주소에 가볍게 물어 본다 — 토큰·비밀번호 없음(사용자 결정).
// - Jupyter 이미지: GET /api/status → last_activity(ISO)   · code-server 이미지: GET /healthz → lastHeartbeat(ms)
// - 응답 시각이 앞으로 갔을 때만 touchActivity(ms 로 바꿔서; 지금으로 자름, +5분보다 먼 미래는 무시). 모양이 맞는 2xx 응답에만 markSeen(사라짐 판정용).
// - 한 번도 성공 못 한 파드는 준비된 시각(모르면 시작 시각)부터 15분까지 유휴 정지 제외(idleExempt — reaper 가 부른다). 모르는 모양·오류는 10분에 한 번만 경고.
// - 시간 제한 5초, 동시 8. 정지·배포 중인 파드는 묻지 않는다. 실패는 로그에 행 id·종류만(주소·쿼리 없음).
import { log } from '../log';
import { isDeploying, liveRows, mapLimit, markReady, markSeen, podRow, podUrl, touchActivity, type MyPod, type PodRow } from './pods';
import { RUNPOD_TOOLS } from '@/lib/runpod';

export const ACTIVITY_INTERVAL_MS = 60_000;
export const ACTIVITY_TIMEOUT_MS = 5_000;
export const ACTIVITY_CONCURRENCY = 8;
/** 폴링이 한 번도 성공하지 못한 파드를 유휴로 끄지 않는 시간(파드가 준비된 시각부터, 모르면 시작 시각부터) */
export const FIRST_POLL_GRACE_MS = 15 * 60_000;
const FUTURE_SLACK_MS = 5 * 60_000;
const WARN_EVERY_MS = 10 * 60_000;

// 실파드 확인(2026-11-02, 브라우저 탭 없음): 폴링 자체는 활동을 갱신하지 않는다.
// - Jupyter GET /api/status — RunPod 프록시 너머로 인증 없이 열리고, 70초 간격으로 2분 넘게 물어도 last_activity 는 그대로.
// - code-server GET /healthz — 탭이 없으면 {"status":"expired","lastHeartbeat":0}(0 = 없음·만료). 폴링해도 그대로 → 0 은 "활동 없음"이지 오류가 아니다.

// 한 번이라도 모양이 맞는 응답을 받은 파드(행 id) — 유휴 정지 유예·준비됨 판단용. 서버 재시작 때 비워진다(유예는 준비 15분까지라 문제 없음).
// globalThis 에 둔다 — 폴링(커스텀 서버 tsx)과 준비 확인(Next 번들의 /me 라우트)이 이 모듈을 따로 읽는다
const shared = globalThis as unknown as { __axlabRunpodPolled?: { ok: Set<string>; readyCheckedAt: Map<string, number>; firstOkAt: Map<string, number>; ready: Set<string> } };
const polled = (shared.__axlabRunpodPolled ??= { ok: new Set(), readyCheckedAt: new Map(), firstOkAt: new Map(), ready: new Set() });
const polledOk = polled.ok;
const lastWarn = new Map<string, number>();
const warnLimited = (key: string, msg: string, meta: Record<string, unknown>, now: number) => {
  if (now - (lastWarn.get(key) ?? -Infinity) < WARN_EVERY_MS) return;
  lastWarn.set(key, now);
  log.warn(msg, meta);
};
export function resetActivityStateForTests(): void {
  polledOk.clear();
  polled.readyCheckedAt.clear();
  polled.firstOkAt.clear();
  polled.ready.clear();
  lastWarn.clear();
}

/**
 * 정리기: 폴링이 아직 한 번도 성공하지 못한 파드는 준비된 시각(readyAt — 모르면 시작 시각)부터 15분까지 유휴로 끄지 않는다
 * (폴링이 안 되는 것과 안 쓰는 것을 구분 못 하므로). maxHours 는 그대로
 */
export function idleExempt(r: Pick<PodRow, 'id' | 'startedAt' | 'readyAt'>, now = Date.now()): boolean {
  return !polledOk.has(r.id) && now - (r.readyAt ?? r.startedAt) < FIRST_POLL_GRACE_MS;
}

/** 응답 본문 → 마지막 활동 시각(ms, 지금보다 앞서지 않게 자른다). 모르는 모양 'bad' · 활동 없음(0) 'none' */
export function remoteActivityMs(kind: 'jupyter' | 'codeserver', body: unknown, now: number): number | 'none' | 'bad' {
  if (!body || typeof body !== 'object') return 'bad';
  const raw = kind === 'jupyter' ? (body as { last_activity?: unknown }).last_activity : (body as { lastHeartbeat?: unknown }).lastHeartbeat;
  if (kind === 'codeserver' && raw === 0) return 'none';
  const ms = kind === 'jupyter' ? (typeof raw === 'string' ? Date.parse(raw) : NaN) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return 'bad';
  // 너무 먼 미래는 시계가 어긋난 것 — 무시. 가까운 미래는 지금으로 자른다
  if (ms > now + FUTURE_SLACK_MS) return 'bad';
  return Math.round(Math.min(ms, now));
}

/** 이미지가 여는 도구마다 한 번씩 묻는다 — 통합 이미지는 Jupyter(8888 /api/status)와 code-server(8080 /healthz) 둘 */
const probesOf = (): { kind: 'jupyter' | 'codeserver'; path: string; port: number }[] => [
  { kind: 'jupyter', path: '/api/status', port: RUNPOD_TOOLS.jupyter.port },
  { kind: 'codeserver', path: '/healthz', port: RUNPOD_TOOLS.vscode.port },
];

/** 한 도구에 한 번 묻는다: 모양 맞는 응답이면 ok(+ 마지막 활동 시각, 활동 없음이면 undefined), 아니면 ok:false */
async function probeTool(
  r: Pick<PodRow, 'id' | 'podId' | 'image'>,
  p: { kind: 'jupyter' | 'codeserver'; path: string; port: number },
  timeoutMs: number,
  now: number,
): Promise<{ ok: boolean; at?: number; status?: number; err?: string }> {
  try {
    // cache: 'no-store' — Next 라우트 안의 fetch 캐시를 타지 않게(늘 지금 상태를 묻는다)
    const res = await fetch(podUrl(r.podId as string, r.image, p.port) + p.path, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs), redirect: 'manual', headers: { accept: 'application/json' } });
    if (res.status < 200 || res.status >= 300) {
      void res.body?.cancel().catch(() => undefined);
      return { ok: false, status: res.status };
    }
    const at = remoteActivityMs(p.kind, await res.json().catch(() => null), now);
    if (at === 'bad') return { ok: false, status: -1 };
    return { ok: true, at: at === 'none' ? undefined : at };
  } catch (e) {
    // 시간 초과·연결 오류도 실패. 오류 문구에 주소가 들어갈 수 있다 — 이름만
    return { ok: false, err: e instanceof Error ? e.name : 'error' };
  }
}

/** 준비 확인을 다시 하는 간격(같은 파드) — 학습 화면이 몇 초마다 /me 를 물어도 파드에는 이 간격에 한 번만 */
export const READY_RECHECK_MS = 3_000;
export const READY_TIMEOUT_MS = 3_000;
/**
 * 첫 응답 뒤 이만큼 지나 다시 응답해야 준비됨. 실파드 확인(2026-11-02): 켜진 직후 RunPod 프록시가 200·404·502 를 오가고, 그때 iframe 을 띄우면
 * JupyterLab 본 스크립트 요청이 끊겨 빈 화면으로 남았다.
 */
export const READY_SETTLE_MS = 10_000;

/**
 * 준비됨 판정의 한 걸음(학습 화면 확인 podReady·활동 폴링이 함께 쓴다): 모양 맞는 응답(ok)이 READY_SETTLE_MS 이상 떨어져 두 번 —
 * 사이에 실패(오류 상태·모양 틀림·시간 초과·연결 오류)가 끼면 처음부터. 준비되면 DB readyAt 을 적는다(정리기 준비 감시·서버 재시작 뒤에도). 준비됐으면 true
 */
export function noteProbe(rowId: string, ok: boolean, now: number): boolean {
  if (polled.ready.has(rowId)) return true;
  if (!ok) {
    polled.firstOkAt.delete(rowId);
    return false;
  }
  const first = polled.firstOkAt.get(rowId);
  if (first === undefined || now < first) {
    polled.firstOkAt.set(rowId, now);
    return false;
  }
  if (now - first < READY_SETTLE_MS) return false;
  polled.ready.add(rowId);
  polled.readyCheckedAt.delete(rowId);
  polled.firstOkAt.delete(rowId);
  markReady(rowId, now);
  return true;
}

/**
 * 파드 웹 서버(Jupyter·code-server)가 응답하는지 — 학습 화면이 iframe 을 띄울 때를 고른다(켜진 직후 1분쯤은 이미지 받기·부팅 중이라
 * RunPod 프록시 오류 화면이 보인다). 판정은 noteProbe. 확인은 READY_RECHECK_MS 에 한 번, 실패는 조용히 false.
 */
export async function podReady(r: Pick<PodRow, 'id' | 'status' | 'podId' | 'image' | 'readyAt'>, now = Date.now()): Promise<boolean> {
  if (r.status !== 'running' || !r.podId) return false;
  if (r.readyAt || polled.ready.has(r.id)) return true;
  const last = polled.readyCheckedAt.get(r.id);
  if (last !== undefined && now - last < READY_RECHECK_MS) return false;
  polled.readyCheckedAt.set(r.id, now);
  // 모든 도구가 응답해야 준비됨 — 탭을 눌렀는데 아직 안 뜬 도구가 없게
  const results = await Promise.all(probesOf().map((p) => probeTool(r as Pick<PodRow, 'id' | 'podId' | 'image'>, p, READY_TIMEOUT_MS, now)));
  return noteProbe(r.id, results.every((x) => x.ok), now);
}

/** 응답용 — 파드에 ready 를 채운다(켜진 파드만 확인) */
export async function withReady(pod: MyPod): Promise<MyPod> {
  const r = pod.status === 'running' ? podRow(pod.id) : undefined;
  return { ...pod, ready: r ? await podReady(r) : false };
}

async function pollOne(r: PodRow, now: number): Promise<void> {
  if (!r.podId) return;
  const probes = probesOf();
  const results = await Promise.all(probes.map((p) => probeTool(r, p, ACTIVITY_TIMEOUT_MS, now)));
  // 모두 응답해야 "준비됨" 판정에 쓴다(noteProbe) — 한 도구만 죽어도 준비 감시가 놓치지 않게
  noteProbe(r.id, results.every((x) => x.ok), now);
  results.forEach((x, i) => {
    if (x.ok) return;
    if (x.status !== undefined && x.status >= 0) warnLimited(r.id + ':status:' + probes[i].kind, 'runpod activity poll: bad status', { pod: r.id, kind: probes[i].kind, status: x.status }, now);
    else if (x.status === -1) warnLimited(r.id + ':shape:' + probes[i].kind, 'runpod activity poll: unexpected response shape', { pod: r.id, kind: probes[i].kind }, now);
    else warnLimited(r.id + ':err:' + probes[i].kind, 'runpod activity poll failed', { pod: r.id, kind: x.err ?? 'error' }, now);
  });
  // 한 도구라도 모양 맞는 응답이 있으면 "본 것"으로 — 활동은 가장 최근 것
  const okRes = results.filter((x) => x.ok);
  if (okRes.length === 0) return;
  markSeen(r.id, now);
  polledOk.add(r.id);
  const ats = okRes.map((x) => x.at).filter((x): x is number => x !== undefined);
  if (ats.length) touchActivity(r.id, Math.max(...ats));
}

/** 켜진 파드를 한 번 훑는다. 물어 본 파드 수 */
export async function pollActivity(now = Date.now()): Promise<number> {
  const rows = liveRows().filter((r) => r.status === 'running' && r.podId && !isDeploying(r.id));
  await mapLimit(rows, ACTIVITY_CONCURRENCY, (r) => pollOne(r, now));
  const ids = new Set(liveRows().map((r) => r.id));
  for (const id of polledOk) if (!ids.has(id)) polledOk.delete(id);
  for (const m of [polled.readyCheckedAt, polled.firstOkAt]) for (const id of m.keys()) if (!ids.has(id)) m.delete(id);
  for (const id of polled.ready) if (!ids.has(id)) polled.ready.delete(id);
  return rows.length;
}

/** 서버 시작 때 부른다(주기 1분, 겹치면 건너뜀). 돌려주는 함수로 멈춘다 */
export function startRunpodActivityPoll(): () => void {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await pollActivity();
    } catch (e) {
      log.error('runpod activity poll round failed', { err: e });
    } finally {
      busy = false;
    }
  }, ACTIVITY_INTERVAL_MS);
  t.unref();
  return () => clearInterval(t);
}
