import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCourseStore } from '@/lib/course/store';
import type { Quiz, Student } from '@/lib/course/types';

// 특성 고정(과정 화면 스토어): 공개 상태·동작 이름, API 실패 → 토스트 문구, 연타 방지, 지우기 경로.
// 스토어를 도메인 모듈로 나눠도 같아야 한다.

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let reply: (method: string, url: string, body: unknown) => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  // 확인 창이 버튼에 초점을 옮긴다(document.getElementById) — 노드에는 없다
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const method = init.method || 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    return reply(method, url, body);
  });
});
// 확인 창의 초점 타이머(30ms)가 끝난 뒤에 document 스텁을 걷는다(남은 타이머가 document 없이 돌지 않게)
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 50));
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const quiz: Quiz = {
  id: 'z1', title: '퀴즈', desc: '', start: '2026-11-02T09:00', end: '2026-11-08T23:59', limit: 10, attempts: 1,
  reveal: 'instant', showAnswers: true, pass: 0, shuffleQ: false, shuffleO: false, visible: false,
  questions: [{ id: 'q1', type: 'mc', prompt: 'p', options: ['a', 'b'], answer: 0 }],
};
function makeStore() {
  const store = createCourseStore({
    viewerRole: 'staff', initialTab: 'settings', courseId: 'c 1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    members: { students: [], assists: [] },
    quiz: { role: 'staff', canManage: true, quizzes: [quiz], learners: [], subs: {} },
    files: { files: [], canManage: true, maxMb: 5 },
    slide: { id: 'd1', name: '교안.pdf', pages: 3, size: '1 KB', date: '11월 2일' },
  });
  const toasts: string[] = [];
  store.subscribe((s, prev) => {
    if (s.toast && s.toast !== prev.toast) toasts.push(s.toast);
  });
  return { store, toasts };
}

test('공개 상태·동작 이름이 그대로다', () => {
  const { store } = makeStore();
  const s = store.getState();
  const fns = Object.keys(s).filter((k) => typeof (s as unknown as Record<string, unknown>)[k] === 'function').sort();
  const vals = Object.keys(s).filter((k) => typeof (s as unknown as Record<string, unknown>)[k] !== 'function').sort();
  expect(fns).toMatchInlineSnapshot(`
    [
      "addAssist",
      "addPdf",
      "addPending",
      "addStudent",
      "applyInkClear",
      "applyInkErase",
      "applyInkLive",
      "applyInkStroke",
      "applyLabBackend",
      "applyLabMine",
      "applyRunpodAlert",
      "applyRunpodMine",
      "applyRunpodStartAll",
      "applyRunpodStarted",
      "applyRunpodUpdate",
      "applySeatUpdate",
      "applySlidePage",
      "askCancel",
      "askOk",
      "askThen",
      "attachFile",
      "auditCsvUrl",
      "backToList",
      "blankQ",
      "closeSeatView",
      "composerInput",
      "composerKey",
      "confirmResetPw",
      "connectChat",
      "createChannel",
      "curQuiz",
      "deleteQ",
      "dispose",
      "dividerKey",
      "doUpload",
      "downloadFile",
      "entryCopyPin",
      "entryRegenPin",
      "entrySave",
      "entryToggle",
      "entryToggleAccount",
      "envAdd",
      "envRemove",
      "envRevert",
      "envSave",
      "envSetRow",
      "envToggleShow",
      "goChannel",
      "goInstructor",
      "goQ",
      "goTab",
      "guardLeave",
      "ide",
      "inkClear",
      "inkCommit",
      "inkErase",
      "inkLive",
      "inkLiveCancel",
      "inkMove",
      "inkRedo",
      "inkReplace",
      "inkUndo",
      "insertText",
      "joinInk",
      "keyCancelEdit",
      "keyRemove",
      "keyRunTest",
      "keySaveKey",
      "keyStartEdit",
      "keysLoad",
      "labDenied",
      "labFrameLoaded",
      "labObserved",
      "labObservedEnd",
      "liveInk",
      "loadAudit",
      "loadChannel",
      "loadInk",
      "loadMyLab",
      "logout",
      "manageQuiz",
      "modalEscape",
      "mutateMsg",
      "myId",
      "nextPage",
      "onEscape",
      "onOutsidePointer",
      "openAssist",
      "openDm",
      "openExcel",
      "openFile",
      "openHelp",
      "openMsgFile",
      "openQEdit",
      "openQuizMeta",
      "openSeat",
      "openStudent",
      "orIssue",
      "orIssueAll",
      "orRevoke",
      "patch",
      "pickMention",
      "pickXlFile",
      "post",
      "prevPage",
      "previewFile",
      "qeSet",
      "qeValid",
      "qmError",
      "qmSet",
      "qmValid",
      "refreshQuizzes",
      "registerExcel",
      "removeAssist",
      "removeFile",
      "removePkg",
      "removeQuiz",
      "removeSlide",
      "removeStudent",
      "resetStudentPw",
      "revokeSeat",
      "rpClearPyproject",
      "rpDeleteOrphanVolume",
      "rpDeleteVolume",
      "rpDeleteVolumes",
      "rpLoadMine",
      "rpLoadOptions",
      "rpLoadPods",
      "rpLoadSettings",
      "rpOpen",
      "rpOpenPod",
      "rpRevert",
      "rpSave",
      "rpSaveSchedule",
      "rpSetBackend",
      "rpSetDraft",
      "rpSetSchedule",
      "rpStartAll",
      "rpStartLab",
      "rpStopAll",
      "rpStopMine",
      "rpStopPod",
      "rpTestS3",
      "rpUploadPyproject",
      "saveBasic",
      "saveDraft",
      "saveQ",
      "saveQuizMeta",
      "saveRuntime",
      "sendMsg",
      "sendReply",
      "setAnswer",
      "setAuditFilter",
      "setFeature",
      "setForm",
      "setKey",
      "setMode",
      "setMyLab",
      "setOpenaiCompat",
      "setResetPw",
      "setRuntimeDraft",
      "setRuntimeIde",
      "setSeats",
      "setVisible",
      "showToast",
      "sortBy",
      "startDrag",
      "startQuiz",
      "stopTimer",
      "submitQuiz",
      "takeKey",
      "tick",
      "toggleLabOpens",
      "toggleNav",
      "toggleReact",
      "toggleShare",
      "trySubmit",
      "uploadMaterials",
      "viewResult",
      "viewSeat",
      "zoomIn",
      "zoomOut",
    ]
  `);
  expect(vals.length).toBeGreaterThan(90);
  expect(vals).toContain('csSlide');
  expect(vals).toContain('toast');
  expect(vals).toEqual(expect.arrayContaining(['audit', 'auditFilter', 'auditActors', 'labOpens', 'ink', 'inkCanWrite', 'inkHistory']));
  expect(vals).toEqual(expect.arrayContaining(['rp', 'rpOptions', 'rpDelivery', 'rpPyproject', 'rpS3Test', 'rpSchedule', 'rpMine', 'rpPods']));
});

test('과정 설정 저장 실패 → 문구(입장 비밀번호 먼저·PIN 중복·권한·그 밖), 응답에 과정이 없어도 실패로', async () => {
  const { store, toasts } = makeStore();
  const cases: Array<[number, unknown, string]> = [
    [400, { error: 'Entry password required' }, '입장 비밀번호(숫자 4자리)를 먼저 정해 주세요'],
    [400, { error: 'other' }, '저장하지 못했어요. 잠시 후 다시 시도해 주세요'],
    [409, { error: 'PIN is already in use' }, '이미 다른 과정에서 쓰는 PIN이에요'],
    [403, { error: 'Forbidden' }, '과정 설정을 바꿀 권한이 없어요'],
    [500, null, '저장하지 못했어요. 잠시 후 다시 시도해 주세요'],
    [200, { nothing: true }, '저장하지 못했어요. 잠시 후 다시 시도해 주세요'],
  ];
  for (const [status, body] of cases) {
    reply = () => new Response(body === null ? 'x' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    store.getState().patch({ toast: '' });
    await store.getState().entryRegenPin();
  }
  expect(toasts).toEqual(cases.map((c) => c[2]));
  expect(calls[0]).toEqual({ method: 'PATCH', url: '/api/courses/c%201', body: { entry: { regenPin: true } } });
  // 성공: 응답 과정으로 상태를 바꾸고 문구
  reply = () => Response.json({ course: { name: '과정', startDate: '2026-11-02', endDate: '2026-11-20', pin: '123456', pinEnabled: true, accountEnabled: true, hasEntryPassword: true, features: {}, ide: 'jupyter' } });
  await store.getState().entryRegenPin();
  expect(store.getState().entry).toMatchObject({ pin: '123456', pinDraft: '123456' });
  expect(toasts.at(-1)).toBe('과정 PIN을 123456(으)로 바꿨어요');
  // 네트워크 오류(status 0)
  reply = () => Promise.reject(new Error('offline'));
  store.getState().patch({ toast: '' });
  await store.getState().saveBasic();
  expect(toasts.at(-1)).toBe('저장하지 못했어요. 잠시 후 다시 시도해 주세요');
});

test('새 PIN: 입장 비밀번호 칸에 새 4자리가 있으면 같이 보내 첫 PIN 을 한 번에 정한다(QA 2026-11-02)', async () => {
  const { store, toasts } = makeStore();
  reply = () => Response.json({ course: { name: '과정', startDate: '2026-11-02', endDate: '2026-11-20', pin: '654321', pinEnabled: true, accountEnabled: true, hasEntryPassword: true, features: {}, ide: 'jupyter' } });
  store.getState().setForm('entry', { pwDraft: '2468' });
  await store.getState().entryRegenPin();
  expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/courses/c%201', body: { entry: { regenPin: true, password: '2468' } } });
  expect(store.getState().entry).toMatchObject({ pin: '654321', pinDraft: '654321', pw: '2468', pwSet: true });
  expect(toasts.at(-1)).toBe('과정 PIN을 654321(으)로 정하고 입장 비밀번호를 저장했어요');
  // 이미 저장한 비밀번호 그대로면 PIN 만
  await store.getState().entryRegenPin();
  expect(calls.at(-1)!.body).toEqual({ entry: { regenPin: true } });
});

test('명단 실패 → 문구(남의 아이디는 서버 문구 그대로), 연타는 한 번만 보낸다', async () => {
  const { store, toasts } = makeStore();
  store.getState().setForm('stForm', { name: '홍길동', email: '', pw: 'abcdef' });
  const cases: Array<[number, unknown, string]> = [
    [409, { error: '이미 다른 과정에서 쓰는 아이디예요' }, '이미 다른 과정에서 쓰는 아이디예요'],
    [409, { error: 'Already a member' }, '이미 이 과정에 등록된 사람이에요'],
    [403, { error: 'Forbidden' }, '교육생을 관리할 권한이 없어요'],
    [400, { error: 'x' }, '입력한 내용을 확인해 주세요'],
    [500, { error: 'x' }, '저장하지 못했어요. 잠시 후 다시 시도해 주세요'],
  ];
  for (const [status, body] of cases) {
    reply = () => Response.json(body, { status });
    store.getState().patch({ toast: '' });
    await store.getState().addStudent();
  }
  expect(toasts).toEqual(cases.map((c) => c[2]));
  // 연타: 앞 요청이 끝나기 전 두 번째는 보내지 않는다
  let release!: (r: Response) => void;
  reply = () => new Promise<Response>((r) => (release = r));
  const n = calls.length;
  const a = store.getState().addStudent();
  const b = store.getState().addStudent();
  await flush();
  expect(calls.length).toBe(n + 1);
  const st: Student = { id: 'u1', name: '홍길동', email: '', method: 'account', status: '로그인 전', last: '–' };
  release(Response.json({ student: st, existing: false }, { status: 201 }));
  await Promise.all([a, b]);
  expect(store.getState().csStudents).toHaveLength(1);
  expect(toasts.at(-1)).toBe('홍길동 등록 완료 · 초기 비밀번호 abcdef');
  // 내보내기도 같은 명단 호출(실패 문구)
  reply = () => Response.json({ error: 'Forbidden' }, { status: 403 });
  store.getState().removeStudent(store.getState().csStudents[0]);
  store.getState().askOk();
  await flush();
  expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/courses/c%201/members/u1' });
  expect(toasts.at(-1)).toBe('교육생을 관리할 권한이 없어요');
  expect(store.getState().csStudents).toHaveLength(1);
});

test('퀴즈 관리 실패 → 문구, 연타는 한 번만 보낸다, 성공하면 응답 퀴즈로 바꾼다', async () => {
  const { store, toasts } = makeStore();
  store.getState().manageQuiz('z1');
  const cases: Array<[number, string]> = [
    [403, '퀴즈를 관리할 권한이 없어요'],
    [400, '입력한 내용을 확인해 주세요'],
    [500, '저장하지 못했어요. 잠시 후 다시 시도해 주세요'],
  ];
  for (const [status] of cases) {
    reply = () => Response.json({ error: 'x' }, { status });
    store.getState().patch({ toast: '' });
    await store.getState().setVisible(true);
  }
  expect(toasts).toEqual(cases.map((c) => c[1]));
  let release!: (r: Response) => void;
  reply = () => new Promise<Response>((r) => (release = r));
  const n = calls.length;
  const a = store.getState().setVisible(true);
  const b = store.getState().setVisible(true);
  await flush();
  expect(calls.length).toBe(n + 1);
  release(Response.json({ quiz: { ...quiz, visible: true } }));
  await Promise.all([a, b]);
  expect(store.getState().quizzes[0].visible).toBe(true);
  expect(toasts.at(-1)).toBe('학습자에게 공개했어요');
  expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: '/api/courses/c%201/quizzes/z1', body: { visible: true } });
});

test('교안 지우기: 404 는 이미 없는 것으로 보고 지운다, 403·그 밖은 문구만', async () => {
  const { store, toasts } = makeStore();
  store.getState().patch({ uploads: [{ id: 'd1', name: '교안.pdf', folder: 'slides', kind: 'PDF', owner: '나', date: '', size: '1 KB' }] });
  reply = () => Response.json({ error: 'Forbidden' }, { status: 403 });
  store.getState().removeSlide();
  store.getState().askOk();
  await flush();
  expect(toasts).toEqual(['자료를 관리할 권한이 없어요']);
  expect(store.getState().csSlide).not.toBeNull();
  reply = () => Response.json({ error: 'x' }, { status: 500 });
  store.getState().patch({ toast: '' });
  store.getState().removeSlide();
  store.getState().askOk();
  await flush();
  expect(toasts.at(-1)).toBe('삭제하지 못했어요. 잠시 후 다시 시도해 주세요');
  reply = () => Response.json({ error: 'No slides' }, { status: 404 });
  store.getState().removeSlide();
  store.getState().askOk();
  await flush();
  expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/courses/c%201/slides' });
  expect(store.getState().csSlide).toBeNull();
  expect(store.getState().uploads).toEqual([]);
  expect(toasts.at(-1)).toBe('교안을 삭제했어요');
  // 자료에서 지우기: 404 도 지운 것으로
  store.getState().patch({ uploads: [{ id: 'f9', name: 'a.csv', folder: 'data', kind: 'CSV', owner: '나', date: '', size: '1 KB' }] });
  store.getState().removeFile(store.getState().uploads[0]);
  store.getState().askOk();
  await flush();
  expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/courses/c%201/files/f9' });
  expect(store.getState().uploads).toEqual([]);
  expect(toasts.at(-1)).toBe('‘a.csv’ 파일을 삭제했어요');
});

test('관리 키: RunPod 카드는 /keys/runpod, OpenRouter 는 /keys 로 보내고, keysLoad 가 두 카드 상태를 채운다', async () => {
  const { store } = makeStore();
  reply = () => Response.json({ management: { hasKey: true, last4: 'OR00', savedAt: null, unreadable: false }, runpod: { hasKey: true, last4: 'RP00', savedAt: null, unreadable: false }, openaiCompat: false, learners: [] });
  await store.getState().keysLoad();
  expect(store.getState().keys.runpod).toMatchObject({ hasKey: true, last4: 'RP00' });
  expect(store.getState().keys.openrouter).toMatchObject({ hasKey: true, last4: 'OR00' });
  store.getState().setKey('runpod', { draft: 'rpa_DRAFT0000000000000000' });
  reply = () => Response.json({ ok: true });
  await store.getState().keyRunTest('runpod');
  expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/courses/c%201/keys/runpod' });
  reply = () => Response.json({ management: { hasKey: true, last4: '0000', savedAt: null, unreadable: false } });
  await store.getState().keySaveKey('runpod');
  expect(calls.at(-1)).toMatchObject({ method: 'PUT', url: '/api/courses/c%201/keys/runpod', body: { key: 'rpa_DRAFT0000000000000000' } });
  expect(store.getState().keys.runpod).toMatchObject({ hasKey: true, last4: '0000', draft: '' });
  store.getState().setKey('openrouter', { draft: 'sk-or-v1-draft-000000' });
  reply = () => Response.json({ ok: true });
  await store.getState().keyRunTest('openrouter');
  expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/courses/c%201/keys' });
});
