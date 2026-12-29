// 과정 화면 스토어 · 실습(학습 화면 실습 칸 + 강사 자리 대시보드).
// - 실습 칸: 과정 실습 방식이 'url'(LAB_IFRAME_URL)이면 그 주소, 'client' 면 내 착석(labMine)의 실습 출처를 티켓(POST /api/labs/<labId>/ticket)으로 받아 띄운다.
//   티켓은 60초·한 번이라 실습 칸이 새로 뜰 때마다(loadMyLab) 새로 받는다. 착석·실습 출처가 바뀌면(lab:mine) 다시 받는다.
// - 강사가 보고 있음: lab:observed 로 이름을 더하고 lab:observed-end 로 뺀다.
// - 자리 대시보드(강사·보조강사): 소켓 seats:watch 응답으로 전체, 이후 seats:update 델타(자리 하나·빠진 자리). 자리 폐기는 확인 뒤 DELETE.
import { api } from '@/lib/api';
import type { LabMineEvent, MyLab, SeatDto, SeatUpdate } from '@/lib/seats';
import type { CourseActions, CourseState, CourseStore } from '../store';
import { apiAction, busyGuard, type StoreCtx } from './ctx';

export type LabBackend = 'url' | 'client' | 'runpod';
export type LabStatus = 'none' | 'loading' | 'ready' | 'offline' | 'error';
/** 실습 칸에 보일 것: 과정 주소 iframe · 내 실습 iframe · client 실행 안내 · 불러오는 중 · 자리 PC 연결 안 됨 · 열지 못함 */
export type LabPaneView = 'url' | 'runpod' | 'iframe' | 'join' | 'loading' | 'offline' | 'error';

// 실습 쿠키는 12시간(src/server/lab-ticket.ts LAB_SESSION_TTL_MS) — 넉넉히 앞서 새 티켓으로
const LAB_HOME_REUSE_MS = 11 * 60 * 60 * 1000;
// 실습 화면 403 알림 → 자동 새 티켓은 이 간격에 한 번(거절이 이어지면 다시 열기 화면 — 티켓을 태우며 돌지 않게)
const LAB_DENIED_RETRY_MS = 5 * 60 * 1000;

export type LabActions = Pick<
  CourseActions,
  'loadMyLab' | 'labFrameLoaded' | 'labDenied' | 'setMyLab' | 'applyLabMine' | 'labObserved' | 'labObservedEnd' | 'setSeats' | 'applySeatUpdate' | 'openSeat' | 'viewSeat' | 'closeSeatView' | 'revokeSeat'
>;

export interface LabInit {
  labBackend?: LabBackend;
  myLab?: MyLab | null;
  seats?: SeatDto[];
}

export function labState(o: LabInit): Pick<CourseState, 'labBackend' | 'labMine' | 'labUrl' | 'labFrame' | 'labStatus' | 'labObservers' | 'seats' | 'seatView'> {
  return {
    labFrame: 0,
    labBackend: o.labBackend ?? 'client',
    labMine: o.myLab ?? null,
    labUrl: null,
    labStatus: 'none',
    labObservers: [],
    seats: sortSeats(o.seats ?? []),
    seatView: null,
  };
}

const sortSeats = (list: SeatDto[]) => list.slice().sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.labId.localeCompare(b.labId));

/** 실습 칸에 무엇을 보일지(화면과 테스트가 같은 규칙) */
export function selectLabPane(s: Pick<CourseStore, 'labBackend' | 'labMine' | 'labUrl' | 'labStatus'>): LabPaneView {
  if (s.labBackend === 'url') return 'url';
  if (s.labBackend === 'runpod') return 'runpod';
  if (!s.labMine) return 'join';
  if (s.labUrl && (s.labStatus === 'ready' || s.labStatus === 'loading')) return 'iframe';
  if (s.labStatus === 'offline') return 'offline';
  if (s.labStatus === 'error') return 'error';
  return 'loading';
}

const ticketUrl = (labId: string) => '/api/labs/' + encodeURIComponent(labId) + '/ticket';
// 새 탭을 먼저 연다(팝업 차단 — 사용자 동작 안에서) → 티켓 주소로. 실습 화면이 LMS 창을 움직이지 못하게 opener 를 끊는다.
type WinLike = { opener: unknown; location: { href: string }; close(): void };

export function labActions(ctx: StoreCtx): LabActions {
  const { set, get, opts } = ctx;
  const courseId = opts.courseId || '';
  // 자리 열기(강사) 실패 문구
  const staffTicket = apiAction(ctx, (r) =>
    r.status === 403 ? '이 자리를 열 권한이 없어요'
      : r.status === 503 ? '자리 PC 가 아직 연결되지 않았어요'
      : r.status === 429 ? '너무 자주 열었어요. 잠시 후 다시 시도해 주세요'
      : '실습 화면을 열지 못했어요. 잠시 후 다시 시도해 주세요');
  const guard = busyGuard();
  // 들어간 실습(티켓을 써서 실습 쿠키가 생김): 실습 칸이 다시 뜰 때 티켓 없이 이 주소로(쓴 티켓 주소를 다시 그리지 않고, 탭 전환마다 티켓을 쓰지 않게)
  let home: { labId: string; origin: string | null; url: string; at: number } | null = null;
  const homeOk = (m: MyLab) => !!home && home.labId === m.labId && home.origin === m.origin && Date.now() - home.at < LAB_HOME_REUSE_MS;
  // 마지막 자동 새 티켓(실습 화면 403 알림) 시각
  let deniedRetryAt = -Infinity;

  // 보기 모달 요청 번호 — 닫기·다른 요청이 오면 늦게 온 티켓은 버린다
  let viewReq = 0;
  // 보기 모달 자동 다시 열기(새 출처): 열기·보기 guard 와 따로(겹쳐도 빠지지 않게), 마지막 요청만 반영, 실패는 토스트 없이 오프라인 그대로
  const reloadView = async (labId: string) => {
    const my = ++viewReq;
    const r = await api<{ url?: string }>('POST', ticketUrl(labId));
    const view = get().seatView;
    if (my !== viewReq || view?.labId !== labId || !r.ok || !r.data?.url) return;
    set({ seatView: { labId, url: r.data.url, origin: view.origin } });
  };

  return {
    loadMyLab: async () => {
      const mine = get().labMine;
      if (get().labBackend !== 'client' || !mine) return;
      // 앞서 띄운 주소(티켓 포함)는 이미 썼다 — 다시 그리지 않는다. 이미 그 주소로 떠 있으면 iframe 도 그대로(labFrame 그대로)
      if (homeOk(mine)) {
        if (get().labUrl === home!.url && get().labStatus === 'ready') return;
        return void set({ labUrl: home!.url, labStatus: 'ready', labFrame: get().labFrame + 1 });
      }
      home = null;
      set({ labUrl: null, labStatus: 'loading' });
      const r = await api<{ url?: string }>('POST', ticketUrl(mine.labId));
      // 기다리는 동안 착석이 바뀌었으면 버린다(새 착석이 다시 받는다)
      if (get().labMine?.labId !== mine.labId) return;
      if (r.ok && r.data?.url) set({ labUrl: r.data.url, labStatus: 'ready', labFrame: get().labFrame + 1 });
      else set({ labUrl: null, labStatus: r.status === 503 ? 'offline' : 'error' });
    },
    labFrameLoaded: () => {
      const st = get();
      if (!st.labMine || !st.labUrl) return;
      try {
        const u = new URL(st.labUrl);
        if (!u.searchParams.has('t')) return;
        u.searchParams.delete('t');
        home = { labId: st.labMine.labId, origin: st.labMine.origin, url: u.toString(), at: Date.now() };
        // 쓴 티켓 주소를 상태에 남기지 않는다 — 다시 마운트한 첫 렌더도 이 주소. 지금 떠 있는 iframe 은 labFrame 이 같아 다시 열지 않는다(IdePane)
        set({ labUrl: home.url });
      } catch {
        // 주소가 이상하면 다음에 새 티켓
      }
    },
    // 실습 출처의 403 화면(티켓 쓰기 실패·실습 쿠키 지워짐·만료): 티켓 없는 주소는 더 못 쓴다 → 새 티켓 한 번, 이어지면 다시 열기 화면
    labDenied: async () => {
      const st = get();
      if (st.labBackend !== 'client' || !st.labMine) return;
      home = null;
      if (Date.now() - deniedRetryAt < LAB_DENIED_RETRY_MS) return void set({ labUrl: null, labStatus: 'error' });
      deniedRetryAt = Date.now();
      await get().loadMyLab();
    },
    setMyLab: (lab) => {
      const st = get();
      const cur = st.labMine;
      if (!lab) {
        home = null;
        if (cur) set({ labMine: null, labUrl: null, labStatus: 'none', labObservers: [] });
        return;
      }
      const again = !cur || cur.labId !== lab.labId || cur.origin !== lab.origin || (lab.online && !cur.online && st.labStatus !== 'ready');
      set(cur && cur.labId !== lab.labId ? { labMine: lab, labObservers: [] } : { labMine: lab });
      if (again) void get().loadMyLab();
    },
    applyLabMine: (e: LabMineEvent) => {
      if (e.courseId !== courseId) return;
      if (!e.seated) {
        // 다른 자리로 옮겼으면 그 자리의 착석 시작이 따로 온다 — 지금 자리일 때만 지운다
        if (get().labMine?.labId === e.labId) get().setMyLab(null);
        return;
      }
      get().setMyLab({ labId: e.labId, online: e.online, origin: e.origin, ide: e.ide });
    },
    labObserved: (e) => {
      const st = get();
      if (st.labMine?.labId !== e.labId || st.labObservers.includes(e.by)) return;
      set({ labObservers: st.labObservers.concat([e.by]) });
    },
    labObservedEnd: (e) => {
      const st = get();
      if (st.labMine?.labId !== e.labId || !st.labObservers.includes(e.by)) return;
      set({ labObservers: st.labObservers.filter((n) => n !== e.by) });
    },
    setSeats: (list) => set({ seats: sortSeats(list) }),
    applySeatUpdate: (u: SeatUpdate) => {
      if (u.courseId !== courseId) return;
      const st = get();
      if ('removed' in u) {
        const patch: Partial<CourseState> = { seats: st.seats.filter((x) => x.labId !== u.removed) };
        if (st.seatView?.labId === u.removed) patch.seatView = null;
        set(patch);
        return;
      }
      const i = st.seats.findIndex((x) => x.labId === u.seat.labId);
      if (i < 0) set({ seats: sortSeats(st.seats.concat([u.seat])) });
      else {
        const seats = st.seats.slice();
        seats[i] = u.seat;
        set({ seats: seats[i].name === st.seats[i].name ? seats : sortSeats(seats) });
      }
      // 보기 모달: 실습 출처가 그대로면(잠깐 끊김 — 공개 모드, LAN 60초 안) 실습 화면을 그대로 둔다.
      // 출처가 없어지면(LAN 포트 닫힘) 오프라인, 새 출처가 생기면 새 티켓 한 번(실패해도 출처가 다시 바뀌기 전엔 다시 시도하지 않음 — '다시 열기' 로)
      const view = get().seatView;
      const origin = u.seat.origin;
      if (view?.labId === u.seat.labId && origin !== view.origin) {
        viewReq++; // 기다리던 티켓(앞 출처 것)은 버린다
        set({ seatView: { labId: view.labId, url: null, origin } });
        if (origin) void reloadView(view.labId);
      }
    },
    // 열기: 새 탭에서 편집(티켓 → 실습 출처). 열면 교육생 화면에 '강사가 보고 있음'(실습 프록시가 알린다)
    openSeat: (labId) =>
      guard(async () => {
        const w = (typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null) as WinLike | null;
        if (w) w.opener = null;
        const url = await staffTicket<{ url?: string }, string>('POST', ticketUrl(labId), undefined, (d) => d.url);
        if (!url) return void w?.close();
        if (w) w.location.href = url;
        else window.open(url, '_blank', 'noopener');
      }),
    // 보기: 모달 iframe(연타는 열기와 같은 guard). 기다리는 동안 닫았거나 다른 자리를 열었으면 버린다
    viewSeat: (labId) =>
      guard(async () => {
        const my = ++viewReq;
        const origin = get().seats.find((x) => x.labId === labId)?.origin ?? null;
        const url = await staffTicket<{ url?: string }, string>('POST', ticketUrl(labId), undefined, (d) => d.url);
        if (url && my === viewReq) set({ seatView: { labId, url, origin } });
      }),
    closeSeatView: () => {
      viewReq++;
      set({ seatView: null });
    },
    // 자리 폐기: 확인 → DELETE. 성공(또는 이미 없는 자리 404)이면 목록에서 바로 뺀다(seats:update removed 도 곧 온다)
    revokeSeat: (seat) => get().askThen({
      title: '자리를 폐기할까요?',
      text: '‘' + seat.name + '’ 자리에서 ' + (seat.userName || '교육생') + ' 님의 연결이 끊겨요. 다시 쓰려면 교육생 PC 에서 연결 명령을 다시 실행하고 자리에 앉아야 해요.',
      okLabel: '폐기',
      danger: true,
      run: async () => {
        const url = '/api/courses/' + encodeURIComponent(courseId) + '/seats/' + encodeURIComponent(seat.labId);
        const r = await api<{ ok?: boolean }>('DELETE', url);
        // 404 = 이미 끝난 자리 — 목록에서 빼고 성공처럼
        if (!r.ok && r.status !== 404) {
          get().showToast(r.status === 403 ? '이 자리를 폐기할 권한이 없어요' : '자리를 폐기하지 못했어요. 잠시 후 다시 시도해 주세요');
          return;
        }
        get().applySeatUpdate({ courseId, removed: seat.labId });
        get().showToast('‘' + seat.name + '’ 자리를 폐기했어요');
      },
    }),
  };
}
