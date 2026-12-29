// 실습 터널 프로토콜 — 교육생 PC 의 client 가 server 의 /tunnel 로 연 WebSocket 하나에 HTTP·WebSocket 스트림을 다중화한다.
// Python client(cli/python/src/axlab/client/protocol.py)와 같은 규약 — 양쪽 테스트가 tests/fixtures/tunnel-frames.json 골든 픽스처를 쓴다.
//
// 프레임 두 종류:
//   텍스트 프레임 = JSON 제어 프레임(아래 ControlFrame). 키 순서는 자유, 인코딩은 공백 없는 JSON.
//   바이너리 프레임 = [4바이트 스트림 id, big-endian uint32][payload] — 바디 조각(base64 없음).
//     · HTTP 스트림: 요청/응답 바디 조각.
//     · WebSocket 스트림: 프레임 하나 = WebSocket 메시지 하나. 기본은 바이너리 메시지이고,
//       바로 앞에 {t:'ws-msg', id, binary:false} 가 오면 텍스트(UTF-8) 메시지다.
//       프레임에 안 들어가는 메시지(> MAX_WS_SINGLE_BYTES)는 조각으로(규약 3): 마지막이 아닌 조각 앞에는 {t:'ws-msg', id, binary, more:true},
//       마지막 조각은 more 없이. 텍스트는 글자 경계에서 자른다(조각마다 올바른 UTF-8). 메시지 전체는 MAX_WS_MESSAGE_BYTES 까지.
// 스트림 id 는 server 가 연결마다 발급한다(1..2^32-1). client 는 server 가 연 id 에만 응답할 수 있다.
//
// 방향:
//   server → client: req · ws-open · end · err · ws-msg · ws-close · credit · ping · cfg · seat · course
//   client → server: res · end · err · ws-msg · ws-close · credit · ping · stats
//   res 는 HTTP 응답 머리, 그리고 ws-open 수락(status 101, 고른 sec-websocket-protocol 헤더) / 거절(그 밖의 status).
// 흐름 제어: 스트림마다 창 STREAM_WINDOW 바이트(바이너리 프레임 payload 기준). 보내는 쪽은 창이 0 보다 클 때만 프레임을 보내고
//   보낸 만큼 창을 줄인다(마지막 프레임이 창을 넘을 수 있다). 받는 쪽은 목적지에 써진 만큼 {t:'credit', id, bytes} 로 돌려준다.
//   · HTTP 바디 프레임 payload 는 CHUNK_BYTES 이하 — 받은 뒤 credit 안 한 양 > STREAM_WINDOW + CHUNK_BYTES 면 위반.
//   · WS 프레임 하나는 MAX_FRAME_BYTES 까지 — 허용 초과분도 MAX_FRAME_BYTES. 조각은 WS_PART_BYTES(다른 스트림이 사이에 낄 수 있게).
//   · 연결 전체의 credit 안 한 양 > MAX_CONN_INFLIGHT 면 위반. client 의 의무: 스트림별 창과 별도로, 자기가 보내고 아직
//     credit 받지 못한 바이트의 연결 전체 합계를 MAX_CONN_INFLIGHT(16MB) 이하로 유지해야 한다 — 넘으면 server 가 1002 로 닫는다.
// 한도: 연결당 동시 스트림 MAX_STREAMS, 그중 WS MAX_WS_STREAMS(넘으면 브라우저에 503).
// 정수 필드(id·status·code·bytes·protocol)는 소수점·지수 표기 금지(1.0 도 거부). 헤더 이름은 받을 때 소문자로.
// course(규약 2): 앉은 자리에만, 앉은 사람 몫으로 — 착석(seat) 직후와 과정 설정이 바뀔 때. env 에 비밀값(키·토큰)이 들어 있으니
//   로그에는 크기만 남긴다. client 는 마지막 course 를 따른다. 모르는 server→client 프레임 종류는 무시한다(규약 2 client 부터).
// 규약 번호(PROTOCOL_VERSION) 규칙: client·server 는 번호가 **같아야** 붙는다(register·cfg 에서 정확히 비교 — 다르면 거절·재설치 안내).
//   그래서 위의 '모르는 종류 무시'는 다른 번호 사이의 호환이 아니라 **같은 번호 안의 앞으로 호환**이다: 옛 client 가 모르는
//   새 server→client 프레임 종류나 기존 프레임의 새 필드(선택 — 없어도 되는 것)를 더하는 것은 번호를 올리지 않고 할 수 있다.
//   기존 프레임의 뜻·필수 필드·검증을 바꾸거나 옛 client 가 그 새 프레임을 꼭 처리해야만 하는 변경은 번호를 올린다(옛 client 는 거절됨).
//   env 의 두 뜻: {} = "변수 없음" — client 는 빈 관리 .env 를 쓴다(이전 값을 지운다).
//                 null = "env 를 지금 줄 수 없음"(합계 64KB 초과·프레임이 제어 프레임 상한을 넘음) — client 는 있는 .env 를 그대로 둔다.
//   materials·practice 의 null 은 "없음/꺼짐"(실습 기능이 꺼지면 practice·materials 는 null).
// 연결 유지: server 는 WebSocket ping 을 PING_INTERVAL_MS 마다 보낸다(답 없으면 끊음). {t:'ping'} 은 client 쪽 생존 신호용(답 없음).
// 제어(텍스트) 프레임 한도: MAX_CONTROL_BYTES(가장 큰 정상 프레임 = 머리글이 든 res/req), stats 는 MAX_STATS_BYTES·자리마다 STATS_MIN_INTERVAL_MS 에
//   하나(사이 것은 마지막 하나만 들고 있다가 간격이 차면 반영)·앉은 자리만. 앉지 않은 자리는 열린 스트림이 없으면 텍스트 프레임 MAX_STATS_BYTES 까지(해석 비용을 묶는다).
// 닫힘 코드(터널): 1002 형식·방향·창 위반 · 1009 프레임 > MAX_FRAME_BYTES·텍스트 한도 초과 · 4000 같은 자리의 새 연결로 교체 · 4001 자리 폐기
//   (client 는 다시 붙지 않는다) · 1001 서버 종료.
//   (브라우저 WS) 터널 끊김·client err → 1011. client 가 보낸 1005 → 1000, 그 밖에 보낼 수 없는 코드 → 1011.

export const PROTOCOL_VERSION = 3;
export const TUNNEL_PATH = '/tunnel';
export const MAX_FRAME_BYTES = 1024 * 1024;
export const STREAM_WINDOW = 256 * 1024;
/** 이보다 큰 WS 메시지는 조각(WS_PART_BYTES)으로 — 큰 노트북 출력·VS Code 확장 호스트 시작 메시지(1MB 넘음) */
export const MAX_WS_SINGLE_BYTES = MAX_FRAME_BYTES - 4;
export const WS_PART_BYTES = 256 * 1024;
export const MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024;
/** 바디를 보낼 때 자르는 크기 — 한 스트림이 연결을 오래 붙잡지 않게 */
export const CHUNK_BYTES = 64 * 1024;
export const MAX_STREAMS = 256;
export const MAX_WS_STREAMS = 64;
export const MAX_CONN_INFLIGHT = 16 * 1024 * 1024;
export const PING_INTERVAL_MS = 20_000;
export const REQUEST_IDLE_MS = 60_000;
export const MAX_STREAM_ID = 0xffffffff;
/** 텍스트(제어) 프레임 상한 — 넘으면 해석하지 않고 1009 */
export const MAX_CONTROL_BYTES = 128 * 1024;
/** stats 프레임 상한(client 의 실제 보고는 1KB 안팎) */
export const MAX_STATS_BYTES = 8 * 1024;
/** 자리마다 stats 최소 간격 — 더 잦은 것은 버린다(client 는 바뀔 때만·최대 30초마다) */
export const STATS_MIN_INTERVAL_MS = 5_000;
/** 닫힘 코드 — 터널: 형식·방향·창 위반 / 프레임 상한 초과 / 같은 자리 새 연결로 교체 / 서버 종료. 브라우저 WS: 터널 끊김·client err */
export const CLOSE = { protocolError: 1002, policy: 1008, frameTooBig: 1009, replaced: 4000, revoked: 4001, shutdown: 1001, browserTunnelLost: 1011 } as const;

export type FrameHeaders = Record<string, string | string[]>;
export type Seat = { userId: string; courseId: string; userSlug: string; courseSlug: string };
/** 실습 자료 최신 버전(client 가 GET /api/seat/materials 로 받아 sha256 을 맞춘다) */
export type CourseMaterials = { version: number; sha256: string; size: number };
/** 실습 패키지 — packages 는 서버가 묶음 + 직접 추가를 푼 최종 목록 */
export type CoursePractice = { preset: string; packages: string[] };
/** env: {} = 변수 없음(빈 .env), null = 지금 줄 수 없음(.env 를 건드리지 않음) — 위 머리말 */
export type CourseFrame = { t: 'course'; env: Record<string, string> | null; materials: CourseMaterials | null; practice: CoursePractice | null };

export type ControlFrame =
  | { t: 'req'; id: number; method: string; path: string; headers: FrameHeaders }
  | { t: 'res'; id: number; status: number; headers: FrameHeaders }
  | { t: 'end'; id: number }
  | { t: 'err'; id: number; msg: string }
  | { t: 'ws-open'; id: number; path: string; headers: FrameHeaders }
  | { t: 'ws-msg'; id: number; binary: boolean; more?: true }
  | { t: 'ws-close'; id: number; code: number }
  | { t: 'credit'; id: number; bytes: number }
  | { t: 'ping' }
  | { t: 'stats'; [k: string]: unknown }
  | { t: 'cfg'; labOrigin: string | null; ide: string | null; protocol: number }
  | { t: 'seat'; seat: Seat | null }
  | CourseFrame;

export type FrameKind = ControlFrame['t'];

/** client 가 server 에 보낼 수 있는 제어 프레임 */
export const CLIENT_FRAME_KINDS: ReadonlySet<FrameKind> = new Set<FrameKind>(['res', 'end', 'err', 'ws-msg', 'ws-close', 'credit', 'ping', 'stats']);

export class ProtocolError extends Error {}

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// 헤더 값: 탭과 보이는 문자(obs-text 포함). CR·LF·NUL 등 제어 문자는 금지(응답 분할 방지)
const HEADER_VALUE = /^[\t\x20-\x7e\x80-￿]*$/;
// 경로: '/' 로 시작, 공백·제어 문자 없음
const PATH = /^\/[\x21-\x7e\x80-￿]*$/;
export const MAX_PATH = 8192;
const MAX_MSG = 1000;
const INT_FIELDS = new Set(['id', 'status', 'code', 'bytes', 'protocol']);

function fail(why: string): never {
  throw new ProtocolError(why);
}

function isId(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_STREAM_ID;
}

function str(o: Record<string, unknown>, k: string, max: number): string {
  const v = o[k];
  if (typeof v !== 'string' || v.length > max) fail(`bad ${k}`);
  return v;
}

function headersOf(v: unknown): FrameHeaders {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('bad headers');
  const out: FrameHeaders = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!TOKEN.test(k)) fail('bad header name');
    const vals = Array.isArray(val) ? val : [val];
    for (const x of vals) if (typeof x !== 'string' || !HEADER_VALUE.test(x)) fail('bad header value');
    out[k.toLowerCase()] = val as string | string[];
  }
  return out;
}

function pathOf(o: Record<string, unknown>): string {
  const p = str(o, 'path', MAX_PATH);
  if (!PATH.test(p)) fail('bad path');
  return p;
}

/** 보낼 req/ws-open 이 받는 쪽 검증을 통과하는지 — 경로가 길면 414, 형식이 틀리면 400, 괜찮으면 null */
export function outgoingProblem(path: string, headers: FrameHeaders): 400 | 414 | null {
  if (path.length > MAX_PATH) return 414;
  if (!PATH.test(path)) return 400;
  try {
    headersOf(headers);
  } catch {
    return 400;
  }
  return null;
}

function idOf(o: Record<string, unknown>): number {
  if (!isId(o.id)) fail('bad id');
  return o.id;
}

function nullableStr(o: Record<string, unknown>, k: string): string | null {
  const v = o[k];
  if (v === null) return null;
  if (typeof v !== 'string' || v.length > MAX_PATH) fail(`bad ${k}`);
  return v;
}

function seatOf(v: unknown): Seat | null {
  if (v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('bad seat');
  const o = v as Record<string, unknown>;
  return { userId: str(o, 'userId', 200), courseId: str(o, 'courseId', 200), userSlug: str(o, 'userSlug', 200), courseSlug: str(o, 'courseSlug', 200) };
}

/** 텍스트 프레임 → 검증된 제어 프레임. 알 수 없는 필드는 버린다(stats 제외). 형식 위반은 ProtocolError. */
export function decodeControl(text: string): ControlFrame {
  let v: unknown;
  const fractional = new WeakSet<object>();
  try {
    // 원문으로 정수 필드의 소수점·지수 표기를 찾는다(JSON.parse 는 1.0 을 1 로 바꿔 버리므로)
    v = JSON.parse(text, function (this: object, key: string, value: unknown, ctx?: { source?: string }) {
      if (typeof value === 'number' && INT_FIELDS.has(key) && !/^-?\d+$/.test(ctx?.source ?? '')) fractional.add(this);
      return value;
    } as (this: unknown, key: string, value: unknown) => unknown);
  } catch {
    fail('bad json');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('not an object');
  const o = v as Record<string, unknown>;
  if (fractional.has(o) && o.t !== 'stats') fail('non-integer number');
  switch (o.t) {
    case 'req':
      return { t: 'req', id: idOf(o), method: methodOf(o), path: pathOf(o), headers: headersOf(o.headers) };
    case 'res': {
      const status = o.status;
      if (!Number.isInteger(status) || (status as number) < 101 || (status as number) > 599) fail('bad status');
      return { t: 'res', id: idOf(o), status: status as number, headers: headersOf(o.headers) };
    }
    case 'end':
      return { t: 'end', id: idOf(o) };
    case 'err':
      return { t: 'err', id: idOf(o), msg: str(o, 'msg', MAX_MSG) };
    case 'ws-open':
      return { t: 'ws-open', id: idOf(o), path: pathOf(o), headers: headersOf(o.headers) };
    case 'ws-msg':
      if (typeof o.binary !== 'boolean') fail('bad binary');
      if (o.more !== undefined && o.more !== true) fail('bad more');
      return { t: 'ws-msg', id: idOf(o), binary: o.binary, ...(o.more ? { more: true as const } : {}) };
    case 'ws-close':
      if (!Number.isInteger(o.code) || (o.code as number) < 1000 || (o.code as number) > 4999) fail('bad code');
      return { t: 'ws-close', id: idOf(o), code: o.code as number };
    case 'credit':
      if (!Number.isInteger(o.bytes) || (o.bytes as number) < 1 || (o.bytes as number) > 0x7fffffff) fail('bad bytes');
      return { t: 'credit', id: idOf(o), bytes: o.bytes as number };
    case 'ping':
      return { t: 'ping' };
    case 'stats':
      return { ...o, t: 'stats' };
    case 'cfg':
      if (!Number.isInteger(o.protocol)) fail('bad protocol');
      return { t: 'cfg', labOrigin: nullableStr(o, 'labOrigin'), ide: nullableStr(o, 'ide'), protocol: o.protocol as number };
    case 'seat':
      return { t: 'seat', seat: seatOf(o.seat) };
    case 'course':
      return courseOf(o);
    default:
      fail('unknown frame');
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const SHA256 = /^[0-9a-f]{64}$/;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

// course 프레임 검증(client 쪽 짝: protocol.py _course_of). 크기는 MAX_CONTROL_BYTES 가 묶는다.
function courseOf(o: Record<string, unknown>): CourseFrame {
  let env: Record<string, string> | null = null;
  if (o.env !== null) {
    if (!isObj(o.env)) fail('bad env');
    env = {};
    for (const [k, v] of Object.entries(o.env)) {
      if (typeof v !== 'string') fail('bad env');
      env[k] = v;
    }
  }
  let materials: CourseMaterials | null = null;
  if (o.materials !== null) {
    const m = o.materials;
    if (!isObj(m) || !isCount(m.version) || !isCount(m.size) || typeof m.sha256 !== 'string' || !SHA256.test(m.sha256)) fail('bad materials');
    materials = { version: m.version, sha256: m.sha256, size: m.size };
  }
  let practice: CoursePractice | null = null;
  if (o.practice !== null) {
    const p = o.practice;
    if (!isObj(p) || !Array.isArray(p.packages) || !p.packages.every((x) => typeof x === 'string')) fail('bad practice');
    practice = { preset: str(p, 'preset', 32), packages: [...(p.packages as string[])] };
  }
  return { t: 'course', env, materials, practice };
}

function methodOf(o: Record<string, unknown>): string {
  const m = str(o, 'method', 32);
  if (!TOKEN.test(m)) fail('bad method');
  return m;
}

export function encodeControl(frame: ControlFrame): string {
  return JSON.stringify(frame);
}

/** 바이너리 프레임: [id uint32 BE][payload] */
export function encodeData(id: number, payload: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(4 + payload.byteLength);
  out.writeUInt32BE(id, 0);
  out.set(payload, 4);
  return out;
}

export function decodeData(buf: Buffer): { id: number; payload: Buffer } {
  if (buf.byteLength < 4) fail('short binary frame');
  const id = buf.readUInt32BE(0);
  if (!isId(id)) fail('bad id');
  return { id, payload: buf.subarray(4) };
}

/** WS 메시지를 프레임 payload 로 나눈다. 텍스트는 글자(UTF-8) 가운데에서 자르지 않는다. */
export function wsParts(payload: Buffer, text: boolean): Buffer[] {
  if (payload.byteLength <= MAX_WS_SINGLE_BYTES) return [payload];
  const out: Buffer[] = [];
  for (let off = 0; off < payload.byteLength; ) {
    let end = Math.min(off + WS_PART_BYTES, payload.byteLength);
    // 이어지는 바이트(10xxxxxx)면 글자 첫 바이트까지 물러난다
    if (text && end < payload.byteLength) while ((payload[end] & 0xc0) === 0x80) end--;
    out.push(payload.subarray(off, end));
    off = end;
  }
  return out;
}
