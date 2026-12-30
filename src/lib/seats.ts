// 자리(교육생 PC client) 화면 공용 — 서버(src/server/seats.ts)와 브라우저(스토어·화면)가 같은 모양을 쓴다.
import { fmtLastSeen } from './time';

/**
 * 착석 고지: 앉은 자리의 실습 환경은 그 과정의 강사·보조강사도 열 수 있다(src/server/seat-access.ts canOpenLab 'staff') —
 * 교육생 PC 에서 그 사람 OS 계정 권한으로 코드·터미널이 돈다. 페어 화면·/join 스크립트·Python client(cli.py REMOTE_ACCESS_NOTICE)가
 * 같은 문장을 보여 준다(tests/fixtures/tunnel-frames.json formats.remoteAccessNotice 로 묶음).
 */
export const SEAT_REMOTE_ACCESS_NOTICE = '자리에 앉으면 이 과정의 강사·보조강사가 이 PC 의 실습 환경(코드·터미널)을 내 계정 권한으로 열어 볼 수 있어요.';

/** client 가 보낸 자원 보고를 서버가 거른 값(알려진 숫자 필드만) */
export interface SeatStats {
  cpu?: number;
  memPct?: number;
  memUsedMb?: number;
  memTotalMb?: number;
  /** 작업 폴더(홈) 디스크 사용률·남은 MB — 교육생 PC 디스크가 차면 실습이 멈춘다 */
  diskPct?: number;
  diskFreeMb?: number;
  gpu?: Array<{ util: number; memUsedMb?: number; memTotalMb?: number }>;
  /** IDE 상태(client 의 짧은 상태 문자열) */
  ide?: string;
  /** 과정 가상 환경(실습 패키지) 설치 상태 + 실패 한 줄(client 문구, 200자까지) — 실습 기능이 꺼져 있으면 없음 */
  practice?: { state: SeatPracticeState; error?: string; warning?: string };
  /** 마지막 실습 자료 적용 결과: 버전 · 이미 있어 건너뛴 파일 수 · 만들지 못한 파일 수 */
  materials?: { version: number; skipped: number; failed: number };
  /** 교육생이 만든 .env 가 있어 과정 환경 변수를 .env.axlp 에 썼다(client 가 그때만 보낸다 — 파일 이름 하나뿐) */
  env?: { file: typeof SEAT_ENV_FALLBACK };
}

/** 교육생 .env 를 건드리지 않을 때 client 가 관리 값을 쓰는 파일(client course_apply.ENV_FALLBACK 와 같음) */
export const SEAT_ENV_FALLBACK = '.env.axlp';

export type SeatPracticeState = 'installing' | 'ready' | 'failed' | 'none';
export const SEAT_PRACTICE_STATES: readonly SeatPracticeState[] = ['installing', 'ready', 'failed', 'none'];
/** 실패 한 줄의 최대 길이(client practice_env.ERROR_MAX 와 같음) */
export const SEAT_PRACTICE_ERROR_MAX = 200;

/** 강사 강의실 화면의 자리 하나(그 과정에 지금 앉은 자리) */
export interface SeatDto {
  labId: string;
  name: string;
  hostname: string;
  os: string;
  ide: string;
  userId: string;
  userName: string;
  online: boolean;
  /** 실습 출처(서버 기준 — 바뀌면 보기 모달이 새 티켓으로, null 이면 LAN 포트 닫힘) */
  origin: string | null;
  stats: SeatStats | null;
  /** 마지막 신호(연결·자원 보고) epoch ms */
  lastSignalAt: number | null;
}

/** seats:update — 바뀐 자리 하나(seat) 또는 과정에서 빠진 자리(removed) */
export type SeatUpdate = { courseId: string; seat: SeatDto } | { courseId: string; removed: string };

/** 자리 client 가 띄우는 IDE(client 가 등록·다시 join 할 때 알린다) */
export type SeatIde = 'jupyter' | 'code-server' | 'vscode';

/** 실습 칸·대시보드에 보일 IDE 이름 */
export const seatIdeName = (ide: SeatIde | string): string => (ide === 'jupyter' ? 'Jupyter' : ide === 'code-server' ? 'code-server' : 'VS Code');

/** 내 착석(학습 화면 실습 칸). origin 이 바뀌면(LAN 포트를 다시 잡음) 티켓을 다시 받는다 */
export interface MyLab {
  labId: string;
  online: boolean;
  origin: string | null;
  /** 그 자리 client 가 쓰는 IDE(착석 끝 알림에는 없음) */
  ide?: SeatIde;
}

/** lab:mine — 내 착석이 바뀜(seated=false 면 그 labId 착석이 끝남) */
export interface LabMineEvent extends MyLab {
  courseId: string;
  seated: boolean;
}

// 실습 iframe sandbox: 실습 화면(교육생 노트북 출력 = 임의 스크립트)은 LMS 와 다른 출처에서만 열리고, LMS 창을 움직이지 못한다(allow-top-navigation 없음)
export const LAB_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals';

/** 실습 출처의 403 화면이 보낸 거절 알림인가 — 지금 띄운 실습 iframe 창(source)·출처(src 의 출처)에서 온 것만 */
export function isLabDeniedMessage(e: { origin: string; source: unknown; data: unknown }, frameWindow: unknown, src: string | null): boolean {
  if (!frameWindow || !src || e.source !== frameWindow) return false;
  const d = e.data as { type?: unknown } | null;
  if (!d || typeof d !== 'object' || d.type !== 'axlp:lab-denied') return false;
  try {
    return new URL(src).origin === e.origin;
  } catch {
    return false;
  }
}

// 교육생 PC 한 줄 설치 명령(서버가 /join·/join.ps1 로 주소·버전을 박은 스크립트를 내려준다 — src/server/join-script.ts).
// 문구는 여기 한 곳: 학습 화면 실습 칸 안내와 서버 시작 배너(server.ts)가 같이 쓴다.
export function joinCommand(serverOrigin: string, windows = false): string {
  return windows ? `irm ${serverOrigin}/join.ps1 | iex` : `curl -fsSL ${serverOrigin}/join | sh`;
}

// 자리 카드의 자원 한 줄: 'CPU 12% · 메모리 48% · GPU 30%'(없는 값은 뺀다)
export function fmtSeatStats(s: SeatStats | null): string {
  if (!s) return '자원 보고 없음';
  const parts: string[] = [];
  if (s.cpu !== undefined) parts.push(`CPU ${s.cpu}%`);
  if (s.memPct !== undefined) parts.push(`메모리 ${s.memPct}%`);
  const free = s.diskFreeMb !== undefined ? `${(s.diskFreeMb / 1024).toFixed(1)}GB 남음` : '';
  if (s.diskPct !== undefined) parts.push(`디스크 ${s.diskPct}%${free ? ` (${free})` : ''}`);
  else if (free) parts.push(`디스크 ${free}`);
  if (s.gpu?.length) parts.push('GPU ' + s.gpu.map((g) => g.util + '%').join(' / '));
  return parts.length ? parts.join(' · ') : '자원 보고 없음';
}

// 책상의 부하 한 줄: 'CPU 12% · 메모리 48%'(디스크·남은 용량은 '자세히' 의 fmtSeatStats)
export function fmtSeatLoad(s: SeatStats | null): string {
  const parts: string[] = [];
  if (s?.cpu !== undefined) parts.push(`CPU ${s.cpu}%`);
  if (s?.memPct !== undefined) parts.push(`메모리 ${s.memPct}%`);
  return parts.length ? parts.join(' · ') : '자원 보고 없음';
}

/** 강의실 책상 배치: 자리 이름 순서(숫자는 크기로 — 2번 다음이 10번)로 고정하고 둘씩 붙인다 */
export function classroomRows(seats: readonly SeatDto[]): SeatDto[][] {
  const sorted = [...seats].sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }) || (a.labId < b.labId ? -1 : 1));
  const out: SeatDto[][] = [];
  for (let i = 0; i < sorted.length; i += 2) out.push(sorted.slice(i, i + 2));
  return out;
}

/** 강의실 머리 한 줄: '10명 접속 · 1명 끊김 · 패키지 문제 1명'(0 인 것은 뺀다, 접속은 늘) */
export function classroomSummary(seats: readonly SeatDto[]): string {
  const online = seats.filter((x) => x.online).length;
  const bad = seats.filter((x) => fmtSeatPractice(x.stats)?.failed).length;
  const parts = [`${online}명 접속`];
  if (seats.length > online) parts.push(`${seats.length - online}명 끊김`);
  if (bad) parts.push(`패키지 문제 ${bad}명`);
  return parts.join(' · ');
}

// 자리 카드의 실습 패키지 한 줄 — 실패면 client 가 보낸 한 줄(없으면 기본 문구). 보고가 없으면 null(줄을 그리지 않음)
export function fmtSeatPractice(s: SeatStats | null): { text: string; failed: boolean } | null {
  const p = s?.practice;
  if (!p) return null;
  switch (p.state) {
    case 'installing':
      return { text: '실습 패키지 설치 중', failed: false };
    case 'ready':
      // 설치는 됐지만 이 사람 IDE 에 잇지 못함(예: 주석이 든 .vscode/settings.json) — 경고 색으로 그 한 줄
      return p.warning ? { text: p.warning, failed: true } : { text: '실습 패키지 준비됨', failed: false };
    case 'none':
      return { text: '실습 패키지 설치 안 함', failed: false };
    default:
      return { text: p.error || '패키지를 설치하지 못했어요', failed: true };
  }
}

// 자리 카드의 실습 자료 한 줄: '실습 자료 v4 · 건너뜀 2 · 못 만듦 1'(0 인 것은 뺀다). 보고가 없으면 null
export function fmtSeatMaterials(s: SeatStats | null): string | null {
  const m = s?.materials;
  if (!m) return null;
  const parts = [`실습 자료 v${m.version}`];
  if (m.skipped) parts.push(`건너뜀 ${m.skipped}`);
  if (m.failed) parts.push(`못 만듦 ${m.failed}`);
  return parts.join(' · ');
}

// 자리 카드의 .env 한 줄 — 교육생 .env 가 있어 .env.axlp 에 썼을 때만(아니면 null)
export function fmtSeatEnv(s: SeatStats | null): string | null {
  return s?.env?.file === SEAT_ENV_FALLBACK ? `내 .env 가 있어 과정 환경 변수는 ${SEAT_ENV_FALLBACK} 에 썼어요` : null;
}

// 마지막 신호: KST '오늘 HH:mm' · '어제 HH:mm' · 'MM.DD HH:mm'
export function fmtLastSignal(at: number | null, now: number): string {
  return at ? fmtLastSeen(at, now) : '—';
}
