// 앱의 모든 시각은 KST(Asia/Seoul) 기준이다 — 서버(컨테이너 TZ)·브라우저의 시간대와 무관하게.
// 퀴즈 응시 기간처럼 화면에서 입력하는 'YYYY-MM-DDTHH:mm' 은 KST 벽시계 시각이고, 저장·비교는 epoch ms 로 한다.
// 한국은 서머타임이 없으므로(1988년 이후) 고정 오프셋 +09:00 으로 해석해도 정확하다.

export const APP_TZ = 'Asia/Seoul';
const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

const p2 = (n: number) => String(n).padStart(2, '0');

const fmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: APP_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export interface KstParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

// epoch ms → KST 벽시계 시각의 각 자리(month 는 1~12)
export function kstParts(ms: number): KstParts {
  const out: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(ms))) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second };
}

const KST_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

// 'YYYY-MM-DD' 또는 'YYYY-MM-DDTHH:mm[:ss]'(KST 벽시계) → epoch ms. 형식이 틀리거나 없는 날짜면 NaN.
export function parseKst(s: string): number {
  const m = KST_RE.exec(String(s ?? '').trim());
  if (!m) return NaN;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return NaN;
  const utc = Date.UTC(y, mo - 1, d, h, mi, se);
  // 2월 30일처럼 넘친 날짜는 거른다
  if (new Date(utc).getUTCDate() !== d) return NaN;
  return utc - KST_OFFSET_MS;
}

// epoch ms → 'YYYY-MM-DDTHH:mm'(KST, 입력 칸·fmtDT 모양)
export function toKstInput(ms: number): string {
  const t = kstParts(ms);
  return `${kstYmdOf(t)}T${p2(t.hour)}:${p2(t.minute)}`;
}

const kstYmdOf = (t: KstParts) => `${t.year}-${p2(t.month)}-${p2(t.day)}`;

// 'YYYY-MM-DD'(KST 날짜)
export function kstYmd(ms: number): string {
  return kstYmdOf(kstParts(ms));
}

// 'HH:mm'
export function kstHm(ms: number): string {
  const t = kstParts(ms);
  return `${p2(t.hour)}:${p2(t.minute)}`;
}

// 'YYYY.MM.DD HH:mm:ss'
export function kstStamp(ms: number): string {
  const t = kstParts(ms);
  return `${t.year}.${p2(t.month)}.${p2(t.day)} ${p2(t.hour)}:${p2(t.minute)}:${p2(t.second)}`;
}

// 'M월 D일'
export function kstMonthDay(ms: number): string {
  const t = kstParts(ms);
  return `${t.month}월 ${t.day}일`;
}

// KST 날짜 번호(1970-01-01 KST 부터 며칠째) — '오늘'·'어제' 경계 비교용
export function kstDayIndex(ms: number): number {
  return Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
}

// 최근 접속: 오늘 HH:mm · 어제 HH:mm · MM.DD HH:mm
export function fmtLastSeen(at: number, now: number): string {
  const hm = kstHm(at);
  const diff = kstDayIndex(now) - kstDayIndex(at);
  if (diff === 0) return '오늘 ' + hm;
  if (diff === 1) return '어제 ' + hm;
  const t = kstParts(at);
  return p2(t.month) + '.' + p2(t.day) + ' ' + hm;
}
