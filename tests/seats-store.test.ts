import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCourseStore, selectLabPane, selectTabEff } from '@/lib/course/store';
import { isLabDeniedMessage, joinCommand, type SeatDto } from '@/lib/seats';

// 과정 화면 스토어 · 실습: 학습 화면 실습 칸(착석 없음 → 안내, 착석 → 티켓 iframe), 강사가 보고 있음 띠, 자리 대시보드 seats:update 반영.

type Call = { method: string; url: string };
let calls: Call[];
let reply: (url: string) => Response;

beforeEach(() => {
  calls = [];
  reply = () => Response.json({ url: 'http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=tk' });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ method: init.method || 'GET', url });
    return reply(url);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const FEATURES = { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true };
function make(o: { role?: 'staff' | 'student'; labBackend?: 'url' | 'client'; myLab?: { labId: string; online: boolean; origin: string | null } | null; seats?: SeatDto[] } = {}) {
  return createCourseStore({
    viewerRole: o.role ?? 'student', initialTab: 'learn', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: FEATURES, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    labBackend: o.labBackend, myLab: o.myLab, seats: o.seats,
  });
}
const seatDto = (labId: string, name: string, extra: Partial<SeatDto> = {}): SeatDto => ({
  labId, name, hostname: 'PC', os: 'linux', ide: 'jupyter', userId: 'u-' + labId, userName: '학생', online: true, origin: 'http://10.0.0.5:3150', stats: null, lastSignalAt: null, ...extra,
});

test('착석 없는 학습자: 실습 칸은 client 실행 안내(서버 주소는 지금 연 주소) — 티켓을 받지 않는다', async () => {
  const store = make();
  expect(selectLabPane(store.getState())).toBe('join');
  await store.getState().loadMyLab();
  expect(calls).toEqual([]);
  expect(joinCommand('http://192.168.0.10:3000')).toBe('curl -fsSL http://192.168.0.10:3000/join | sh');
  expect(joinCommand('http://192.168.0.10:3000', true)).toBe('irm http://192.168.0.10:3000/join.ps1 | iex');
});

test('LAB_IFRAME_URL 과정(labBackend url): 실습 칸은 그 주소 — 티켓 없음', async () => {
  const store = make({ labBackend: 'url', myLab: { labId: 'lab-aaaaaaaa', online: true, origin: 'x' } });
  expect(selectLabPane(store.getState())).toBe('url');
  await store.getState().loadMyLab();
  expect(calls).toEqual([]);
});

test('착석 → 티켓으로 실습 출처 iframe, 자리 PC 연결 안 됨(503) → 안내, 다시 붙으면 다시 받는다', async () => {
  const store = make({ myLab: { labId: 'lab-aaaaaaaa', online: true, origin: 'http://10.0.0.5:3150' } });
  expect(selectLabPane(store.getState())).toBe('loading');
  await store.getState().loadMyLab();
  expect(calls).toEqual([{ method: 'POST', url: '/api/labs/lab-aaaaaaaa/ticket' }]);
  expect(store.getState().labUrl).toBe('http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=tk');
  expect(selectLabPane(store.getState())).toBe('iframe');

  // 서버가 실제로 보내는 순서: 연결 끊김(같은 출처 — 60초 동안 포트 유지) → 포트 닫힘(origin null) → 다시 붙어 포트 다시 열림
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-aaaaaaaa', seated: true, online: false, origin: 'http://10.0.0.5:3150' });
  await flush();
  expect(calls).toHaveLength(1);
  expect(selectLabPane(store.getState())).toBe('iframe');
  reply = () => Response.json({ error: 'Lab is offline' }, { status: 503 });
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-aaaaaaaa', seated: true, online: false, origin: null });
  await flush();
  expect(selectLabPane(store.getState())).toBe('offline');
  expect(store.getState().labUrl).toBeNull();
  reply = () => Response.json({ url: 'http://10.0.0.5:3151/lab/lab-aaaaaaaa/?t=t2' });
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-aaaaaaaa', seated: true, online: true, origin: 'http://10.0.0.5:3151' });
  await flush();
  expect(store.getState().labUrl).toBe('http://10.0.0.5:3151/lab/lab-aaaaaaaa/?t=t2');
});

test('실습 칸이 다시 뜰 때(탭 전환·교안 모드) 쓴 티켓 주소를 다시 그리지 않는다 — 들어간 실습은 티켓 없이, 아니면 새 티켓', async () => {
  const store = make({ myLab: { labId: 'lab-aaaaaaaa', online: true, origin: 'http://10.0.0.5:3150' } });
  await store.getState().loadMyLab();
  expect(store.getState().labUrl).toContain('?t=tk');
  // 티켓 주소를 띄우기 전에 실습 칸이 사라졌다가 다시 뜸 → 새 티켓, 받는 동안 옛 주소를 그리지 않는다
  let release!: () => void;
  reply = () => Response.json({ url: 'http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=t2' });
  const gate = new Promise<void>((r) => (release = r));
  const orig = reply;
  reply = () => orig('');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ method: init.method || 'GET', url });
    await gate;
    return reply(url);
  });
  const p = store.getState().loadMyLab();
  expect(store.getState().labUrl).toBeNull();
  expect(selectLabPane(store.getState())).toBe('loading');
  release();
  await p;
  expect(store.getState().labUrl).toBe('http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=t2');
  // 실습 화면이 열렸다(티켓을 썼다 — 실습 쿠키가 생김) → 다시 뜰 때는 티켓 없이 같은 실습으로, 티켓 요청도 없음
  store.getState().labFrameLoaded();
  const n = calls.length;
  await store.getState().loadMyLab();
  expect(calls).toHaveLength(n);
  expect(store.getState().labUrl).toBe('http://10.0.0.5:3150/lab/lab-aaaaaaaa/');
  expect(selectLabPane(store.getState())).toBe('iframe');
  // 실습 출처가 바뀌면(LAN 포트 다시 잡음) 그 쿠키는 못 쓴다 → 새 티켓
  reply = () => Response.json({ url: 'http://10.0.0.5:3151/lab/lab-aaaaaaaa/?t=t3' });
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-aaaaaaaa', seated: true, online: true, origin: 'http://10.0.0.5:3151' });
  await flush();
  expect(calls).toHaveLength(n + 1);
  expect(store.getState().labUrl).toContain('?t=t3');
});

test('보기 모달: Esc 로 닫힌다 · 같은 출처로 잠깐 끊겼다 붙으면 그대로 · 출처가 없어지면 오프라인, 새 출처면 새 티켓 한 번', async () => {
  const O1 = 'http://10.0.0.5:3150';
  const store = make({ role: 'staff', seats: [seatDto('lab-aaaaaaaa', '1번', { origin: O1 })] });
  const s = () => store.getState();
  await s().viewSeat('lab-aaaaaaaa');
  const first = s().seatView?.url;
  expect(first).toContain('?t=tk');
  const n = calls.length;
  // 잠깐 끊김(공개 모드·LAN 60초 안 — 출처 그대로): iframe 을 지우거나 다시 받지 않는다
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: O1, online: false }) });
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: O1, online: true }) });
  await flush();
  expect(s().seatView?.url).toBe(first);
  expect(calls).toHaveLength(n);
  // LAN 포트가 닫힘 → 오프라인 표시
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: null, online: false }) });
  expect(s().seatView).toMatchObject({ labId: 'lab-aaaaaaaa', url: null });
  // 새 출처로 다시 열림 → 새 티켓 한 번
  reply = () => Response.json({ url: 'http://10.0.0.5:3160/lab/lab-aaaaaaaa/?t=new' });
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: 'http://10.0.0.5:3160', online: true }) });
  await flush();
  expect(s().seatView).toMatchObject({ labId: 'lab-aaaaaaaa', url: 'http://10.0.0.5:3160/lab/lab-aaaaaaaa/?t=new' });
  expect(calls).toHaveLength(n + 1);
  s().onEscape();
  expect(s().seatView).toBeNull();
});

test('보기 모달 자동 다시 열기: 실패하면 자원 보고마다 다시 시도하지 않는다 · 열기와 겹쳐도 빠지지 않는다 · 닫은 뒤 온 티켓은 버린다', async () => {
  const O1 = 'http://10.0.0.5:3150';
  const O2 = 'http://10.0.0.5:3151';
  const store = make({ role: 'staff', seats: [seatDto('lab-aaaaaaaa', '1번', { origin: O1 })] });
  const s = () => store.getState();
  await s().viewSeat('lab-aaaaaaaa');
  reply = () => Response.json({ error: 'Lab is offline' }, { status: 503 });
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: O2 }) });
  await flush();
  const n = calls.length;
  for (let i = 0; i < 5; i++) s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: O2, stats: { cpu: i } }) });
  await flush();
  expect(calls).toHaveLength(n);
  expect(s().seatView).toMatchObject({ url: null });

  // 열기(새 탭)가 티켓을 기다리는 동안 출처가 바뀌어도 모달 다시 열기는 따로 돈다
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  vi.stubGlobal('window', { open: vi.fn(() => ({ opener: null, location: { href: '' }, close: vi.fn() })) });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ method: init.method || 'GET', url });
    if (calls.length === n + 1) await gate;
    return Response.json({ url: 'http://10.0.0.5:3152/lab/lab-aaaaaaaa/?t=again' });
  });
  const opening = s().openSeat('lab-aaaaaaaa');
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: 'http://10.0.0.5:3152' }) });
  await flush();
  expect(s().seatView?.url).toBe('http://10.0.0.5:3152/lab/lab-aaaaaaaa/?t=again');
  release();
  await opening;

  // 티켓을 기다리는 동안 모달을 닫으면 다시 열지 않는다
  let release2!: () => void;
  const gate2 = new Promise<void>((r) => (release2 = r));
  vi.stubGlobal('fetch', async () => {
    await gate2;
    return Response.json({ url: 'http://10.0.0.5:3153/lab/lab-aaaaaaaa/?t=late' });
  });
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: 'http://10.0.0.5:3153' }) });
  s().closeSeatView();
  release2();
  await flush();
  expect(s().seatView).toBeNull();
  const late = s().viewSeat('lab-aaaaaaaa');
  s().closeSeatView();
  await late;
  expect(s().seatView).toBeNull();
});

test('lab:mine: 다른 과정은 무시, 다른 자리의 착석 끝은 무시(옮긴 순서가 뒤섞여도), 지금 자리 끝이면 안내로', async () => {
  const store = make();
  store.getState().applyLabMine({ courseId: 'other', labId: 'lab-bbbbbbbb', seated: true, online: true, origin: 'o' });
  expect(store.getState().labMine).toBeNull();
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-bbbbbbbb', seated: true, online: true, origin: 'o' });
  await flush();
  expect(store.getState().labMine?.labId).toBe('lab-bbbbbbbb');
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-aaaaaaaa', seated: false, online: false, origin: null });
  expect(store.getState().labMine?.labId).toBe('lab-bbbbbbbb');
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-bbbbbbbb', seated: false, online: false, origin: null });
  expect(store.getState().labMine).toBeNull();
  expect(store.getState().labUrl).toBeNull();
  expect(selectLabPane(store.getState())).toBe('join');
});

test('강사가 보고 있음: lab:observed 로 이름을 더하고 lab:observed-end 로 뺀다(내 자리 것만)', () => {
  const store = make({ myLab: { labId: 'lab-aaaaaaaa', online: true, origin: 'o' } });
  const s = () => store.getState();
  s().labObserved({ labId: 'lab-aaaaaaaa', by: '김강사' });
  s().labObserved({ labId: 'lab-aaaaaaaa', by: '김강사' });
  s().labObserved({ labId: 'lab-zzzzzzzz', by: '박강사' });
  s().labObserved({ labId: 'lab-aaaaaaaa', by: '보조1' });
  expect(s().labObservers).toEqual(['김강사', '보조1']);
  s().labObservedEnd({ labId: 'lab-aaaaaaaa', by: '김강사' });
  expect(s().labObservers).toEqual(['보조1']);
});

test('자리 대시보드: seats:update 델타 반영(추가·갱신·빠짐, 다른 과정 무시), 강사에게만 자리 탭', () => {
  const store = make({ role: 'staff', seats: [seatDto('lab-bbbbbbbb', '2번')] });
  const s = () => store.getState();
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번') });
  expect(s().seats.map((x) => x.name)).toEqual(['1번', '2번']);
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-bbbbbbbb', '2번', { online: false, stats: { cpu: 7 } }) });
  expect(s().seats[1]).toMatchObject({ online: false, stats: { cpu: 7 } });
  s().applySeatUpdate({ courseId: 'other', removed: 'lab-aaaaaaaa' });
  expect(s().seats).toHaveLength(2);
  s().applySeatUpdate({ courseId: 'c1', removed: 'lab-aaaaaaaa' });
  expect(s().seats.map((x) => x.labId)).toEqual(['lab-bbbbbbbb']);

  s().patch({ tab: 'seats' });
  expect(selectTabEff(s())).toBe('seats');
  const learner = make();
  learner.getState().patch({ tab: 'seats' });
  expect(selectTabEff(learner.getState())).toBe('learn');
});

test('열기: 새 탭(opener 끊음)을 티켓 주소로 · 보기: 모달 iframe · 실패하면 탭을 닫고 토스트', async () => {
  const tab = { opener: 'lms' as unknown, location: { href: 'about:blank' }, close: vi.fn() };
  vi.stubGlobal('window', { open: vi.fn(() => tab) });
  const store = make({ role: 'staff', seats: [seatDto('lab-aaaaaaaa', '1번')] });
  await store.getState().openSeat('lab-aaaaaaaa');
  expect(tab.opener).toBeNull();
  expect(tab.location.href).toBe('http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=tk');
  await store.getState().viewSeat('lab-aaaaaaaa');
  expect(store.getState().seatView).toMatchObject({ labId: 'lab-aaaaaaaa', url: 'http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=tk' });
  store.getState().applySeatUpdate({ courseId: 'c1', removed: 'lab-aaaaaaaa' });
  expect(store.getState().seatView).toBeNull();

  reply = () => Response.json({ error: 'Lab is offline' }, { status: 503 });
  await store.getState().openSeat('lab-aaaaaaaa');
  expect(tab.close).toHaveBeenCalled();
  expect(store.getState().toast).toBe('자리 PC 가 아직 연결되지 않았어요');
  store.getState().dispose();
});

test('실습 화면이 403(티켓 쓰기 실패·실습 쿠키 지워짐)이라고 알리면 티켓 없는 주소를 버리고 새 티켓 한 번, 또 거절이면 다시 열기 화면', async () => {
  const store = make({ myLab: { labId: 'lab-aaaaaaaa', online: true, origin: 'http://10.0.0.5:3150' } });
  const s = () => store.getState();
  await s().loadMyLab();
  s().labFrameLoaded(); // 403 화면도 onLoad 는 온다 → 티켓 없는 주소가 home 이 된다
  expect(s().labUrl).toBe('http://10.0.0.5:3150/lab/lab-aaaaaaaa/');
  const n = calls.length;
  reply = () => Response.json({ url: 'http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=re' });
  await s().labDenied();
  expect(calls).toHaveLength(n + 1);
  expect(s().labUrl).toContain('?t=re');
  // 새 티켓도 거절(권한 없음 등) → 더 받지 않고 다시 열기 화면
  s().labFrameLoaded();
  await s().labDenied();
  expect(calls).toHaveLength(n + 1);
  expect(selectLabPane(s())).toBe('error');
  // 다시 열기(버튼) → home 이 아니라 새 티켓
  await s().loadMyLab();
  expect(calls).toHaveLength(n + 2);
  expect(s().labUrl).toContain('?t=');
});

test('실습 칸이 다시 떠도 이미 같은 주소로 열려 있으면 iframe 을 다시 그리지 않는다(labFrame 그대로)', async () => {
  const store = make({ myLab: { labId: 'lab-aaaaaaaa', online: true, origin: 'http://10.0.0.5:3150' } });
  await store.getState().loadMyLab();
  store.getState().labFrameLoaded();
  const frame = store.getState().labFrame;
  await store.getState().loadMyLab();
  expect(store.getState().labFrame).toBe(frame);
  expect(selectLabPane(store.getState())).toBe('iframe');
});

test('보기 모달: 티켓을 기다리는 동안 출처가 없어지면(LAN 포트 닫힘) 늦게 온 티켓을 버린다', async () => {
  const store = make({ role: 'staff', seats: [seatDto('lab-aaaaaaaa', '1번', { origin: 'http://10.0.0.5:3150' })] });
  const s = () => store.getState();
  await s().viewSeat('lab-aaaaaaaa');
  // 출처가 새로 바뀌어 다시 열기를 기다리는 중에 포트가 닫힘
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  vi.stubGlobal('fetch', async () => {
    await gate;
    return Response.json({ url: 'http://10.0.0.5:3151/lab/lab-aaaaaaaa/?t=stale' });
  });
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: 'http://10.0.0.5:3151' }) });
  s().applySeatUpdate({ courseId: 'c1', seat: seatDto('lab-aaaaaaaa', '1번', { origin: null, online: false }) });
  release();
  await flush();
  expect(s().seatView).toMatchObject({ labId: 'lab-aaaaaaaa', url: null, origin: null });
});

test('실습 거절 알림은 지금 띄운 실습 iframe 의 출처·창에서 온 것만', () => {
  const frame = {};
  const src = 'http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=x';
  const msg = (o: Partial<{ origin: string; source: unknown; data: unknown }>) => ({ origin: 'http://10.0.0.5:3150', source: frame, data: { type: 'axlab:lab-denied' }, ...o });
  expect(isLabDeniedMessage(msg({}), frame, src)).toBe(true);
  expect(isLabDeniedMessage(msg({ origin: 'http://10.0.0.5:3151' }), frame, src)).toBe(false);
  expect(isLabDeniedMessage(msg({ source: {} }), frame, src)).toBe(false);
  expect(isLabDeniedMessage(msg({ data: 'axlab:lab-denied' }), frame, src)).toBe(false);
  expect(isLabDeniedMessage(msg({}), null, src)).toBe(false);
  expect(isLabDeniedMessage(msg({}), frame, null)).toBe(false);
});

test('자리 폐기: 확인 창 뒤 DELETE, 성공·이미 없는 자리(404)면 목록에서 빼고 토스트, 403 은 권한 문구 · 확인을 취소하면 요청 없음', async () => {
  const list = [seatDto('lab-aaaaaaaa', '1번'), seatDto('lab-bbbbbbbb', '2번')];
  let status = 200;
  reply = () => Response.json(status === 200 ? { ok: true } : { error: 'x' }, { status });
  const store = make({ role: 'staff', seats: list });
  const toasts: string[] = [];
  store.subscribe((s, prev) => { if (s.toast && s.toast !== prev.toast) toasts.push(s.toast); });

  store.getState().revokeSeat(list[0]);
  expect(store.getState().ask?.title).toBe('자리를 폐기할까요?');
  store.getState().askCancel();
  await flush();
  expect(calls).toEqual([]);

  status = 403;
  store.getState().revokeSeat(list[0]);
  store.getState().askOk();
  await flush();
  expect(calls).toEqual([{ method: 'DELETE', url: '/api/courses/c1/seats/lab-aaaaaaaa' }]);
  expect(store.getState().seats).toHaveLength(2);
  expect(toasts).toEqual(['이 자리를 폐기할 권한이 없어요']);

  status = 200;
  store.getState().revokeSeat(list[0]);
  store.getState().askOk();
  await flush();
  expect(store.getState().seats.map((x) => x.labId)).toEqual(['lab-bbbbbbbb']);
  expect(toasts[1]).toBe('‘1번’ 자리를 폐기했어요');

  status = 404;
  store.getState().revokeSeat(list[1]);
  store.getState().askOk();
  await flush();
  expect(store.getState().seats).toEqual([]);
});
