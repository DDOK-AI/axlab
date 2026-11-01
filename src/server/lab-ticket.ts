import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveSecret } from './auth';
import { createSlidingWindow, type SlidingWindow } from './sliding-window';
import type { LabAccess } from './seat-access';
import { LAB_COOKIE_PREFIX } from './tunnel/headers';

// 실습 출처 입장권(티켓)과 실습 세션 쿠키 — 서명만으로 검증한다(DB 없음). 권한은 쓸 때마다 canOpenLab 으로 다시 본다.
// - 티켓: LMS 출처의 POST /api/labs/<labId>/ticket 이 발급 → 실습 출처 /lab/<labId>/?t= 가 한 번 쓰고 쿠키로 바꾼다.
//   60초, 한 번만(쓴 nonce 를 만료까지 메모리에 둔다 — 실습 프록시 프로세스 하나가 소비하므로 충분).
// - 쿠키 `axlab_lab_<labId>`: 12시간, labId·userId 에 묶인다. 다른 labId 의 쿠키·티켓은 서명이 맞아도 거부.
// - 목적(purpose)이 서명에 들어가 티켓을 쿠키로(또는 거꾸로) 쓸 수 없다. 키는 서버 비밀(resolveSecret)에서 따로 뽑는다.

export const LAB_TICKET_TTL_MS = 60_000;
export const LAB_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
// 쓴 티켓 기록 한도 — 넘치면 새 티켓을 받지 않는다(지우면 재사용이 가능해지므로 실패 쪽으로)
export const MAX_USED_TICKETS = 50_000;
// 사람마다 아직 만료 안 된 쓴 티켓 기록 한도
export const MAX_USED_PER_USER = 200;
// 티켓 발급: 사람마다 1분 30회(넘으면 429)
export const TICKET_ISSUE_WINDOW_MS = 60_000;
export const TICKET_ISSUE_MAX = 30;
const MAX_TOKEN_LEN = 1024;

type Purpose = 'ticket' | 'session';
export type TicketClaims = { labId: string; userId: string; role: LabAccess };
export type LabSession = { labId: string; userId: string; exp: number };

let cachedKey: { secret: string; key: Buffer } | null = null;
function key(): Buffer {
  const secret = resolveSecret();
  if (cachedKey?.secret !== secret) cachedKey = { secret, key: createHmac('sha256', secret).update('axlab-lab-proxy-v1').digest() };
  return cachedKey.key;
}

const mac = (purpose: Purpose, body: string) => createHmac('sha256', key()).update(purpose + '.' + body).digest();

function seal(purpose: Purpose, claims: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return body + '.' + mac(purpose, body).toString('base64url');
}

function unseal(purpose: Purpose, token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LEN) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1), 'base64url');
  const want = mac(purpose, body);
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
  try {
    const o: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 티켓 발급(LMS 출처, 권한 확인 뒤) */
export function issueLabTicket(c: TicketClaims, now = Date.now()): string {
  return seal('ticket', { l: c.labId, u: c.userId, r: c.role, n: randomBytes(12).toString('base64url'), e: now + LAB_TICKET_TTL_MS });
}

/**
 * 쓴 티켓 기록(nonce → 만료·사람). 실습 프록시가 하나 갖는다.
 * - 정리: 기록 순서대로 쌓인 대기열의 앞에서 만료된 것만 뺀다(전체 훑기 없음). 티켓 만료가 60초라 순서가 조금 어긋나도 늦어야 60초.
 * - 사람마다 아직 만료 안 된 기록은 MAX_USED_PER_USER 개까지 — 넘치면 **그 사람의** 가장 오래된 기록을 지운다
 *   (그 사람 자신의 옛 티켓만 다시 쓸 수 있게 될 뿐, 한 사람이 표를 채워 모두를 막지 못한다).
 * - 전체가 MAX_USED_TICKETS 에 닿으면 새 티켓을 받지 않는다(실패 쪽으로).
 */
export class UsedTickets {
  private readonly used = new Map<string, { exp: number; user: string }>();
  private readonly byUser = new Map<string, string[]>();
  private queue: string[] = [];
  private head = 0;

  /** 처음 쓰는 것이면 기록하고 true. 이미 썼거나 전체 기록이 가득 찼으면 false. */
  take(nonce: string, exp: number, now: number, user = ''): boolean {
    this.sweep(now);
    if (this.used.has(nonce) || this.used.size >= MAX_USED_TICKETS) return false;
    const mine = this.byUser.get(user) ?? [];
    while (mine.length >= MAX_USED_PER_USER) this.used.delete(mine.shift()!);
    mine.push(nonce);
    this.byUser.set(user, mine);
    this.used.set(nonce, { exp, user });
    this.queue.push(nonce);
    return true;
  }

  private sweep(now: number): void {
    while (this.head < this.queue.length) {
      const n = this.queue[this.head];
      const e = this.used.get(n);
      if (e && e.exp > now) break;
      this.head++;
      if (!e) continue; // 사람별 한도로 이미 지운 것
      this.used.delete(n);
      const mine = this.byUser.get(e.user);
      if (mine) {
        const i = mine.indexOf(n);
        if (i >= 0) mine.splice(i, 1);
        if (!mine.length) this.byUser.delete(e.user);
      }
    }
    if (this.head > 1024 && this.head * 2 > this.queue.length) {
      this.queue = this.queue.slice(this.head);
      this.head = 0;
    }
  }

  get size(): number {
    return this.used.size;
  }
}

/** 티켓을 한 번 쓴다: 서명·labId·만료·처음 쓰는 것인지. 맞으면 클레임, 아니면 null. */
export function redeemLabTicket(token: unknown, labId: string, used: UsedTickets, now = Date.now()): TicketClaims | null {
  const o = unseal('ticket', token);
  if (!o || o.l !== labId || typeof o.u !== 'string' || !o.u || typeof o.n !== 'string' || typeof o.e !== 'number') return null;
  if (o.r !== 'owner' && o.r !== 'staff') return null;
  if (o.e <= now) return null;
  if (!used.take(o.n, o.e, now, o.u)) return null;
  return { labId, userId: o.u, role: o.r };
}

export const labCookieName = (labId: string) => `${LAB_COOKIE_PREFIX}_${labId}`;

/** 실습 세션 쿠키 값(12시간) */
export function issueLabSession(labId: string, userId: string, now = Date.now()): string {
  return seal('session', { l: labId, u: userId, e: now + LAB_SESSION_TTL_MS });
}

/** Cookie 머리글에서 이 실습의 세션을 찾는다. 같은 이름이 여럿이면(다른 출처 스크립트가 심은 가짜 등) 맞는 것 하나라도 있으면 그것. */
export function readLabSession(cookieHeader: string | undefined, labId: string, now = Date.now()): LabSession | null {
  if (!cookieHeader) return null;
  const name = labCookieName(labId);
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    const o = unseal('session', part.slice(eq + 1).trim());
    if (!o || o.l !== labId || typeof o.u !== 'string' || !o.u || typeof o.e !== 'number' || o.e <= now) continue;
    return { labId, userId: o.u, exp: o.e };
  }
  return null;
}

// 티켓 발급 빈도 제한(메모리 — 단일 프로세스). 티켓 라우트(Next 번들)가 쓰므로 globalThis 에.
const g = globalThis as unknown as { __axlabTicketLimiter?: SlidingWindow };
export const ticketLimiter: SlidingWindow = (g.__axlabTicketLimiter ??= createSlidingWindow(TICKET_ISSUE_WINDOW_MS, Date.now));

/** 이 사람이 티켓을 하나 더 받을 수 있으면 기록하고 true */
export function takeTicketQuota(userId: string, now = Date.now()): boolean {
  if (ticketLimiter.recent(userId, now).length >= TICKET_ISSUE_MAX) return false;
  ticketLimiter.push(userId, now);
  return true;
}
