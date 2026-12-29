import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCourseStore } from '@/lib/course/store';
import type { CsSlide, FileItem } from '@/lib/course/types';

// 자료·교안 스토어 동작: 서버 응답으로 목록·교안을 바꾸고, 실패하면 토스트만(목록은 그대로).

type Call = { method: string; url: string };
let calls: Call[];
let reply: (method: string, url: string) => Response;

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const method = init.method || 'GET';
    calls.push({ method, url });
    return reply(method, url);
  });
});
afterEach(() => vi.unstubAllGlobals());

const item = (id: string, name: string, folder = 'data'): FileItem => ({ id, name, folder, kind: 'PDF', owner: '나', date: '2026.11.02 10:00:00', size: '1 KB' });
const deck: CsSlide = { id: 'd1', name: '교안.pdf', pages: 0, size: '1 KB', date: '11월 2일' };

function makeStore(files: FileItem[], slide: CsSlide | null = null) {
  const store = createCourseStore({ viewerRole: 'staff', initialTab: 'files', courseId: 'c1', files: { files, canManage: true, maxMb: 5 }, slide });
  const toasts: string[] = [];
  store.subscribe((s, prev) => { if (s.toast && s.toast !== prev.toast) toasts.push(s.toast); });
  return { store, toasts };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test('doUpload sends each file to the files API and prepends the server items', async () => {
  reply = (_m, url) => Response.json({ file: item('n' + calls.length, url.includes('files') ? 'x' : '?') }, { status: 201 });
  const { store, toasts } = makeStore([item('f1', 'old.csv')]);
  store.getState().addPending([new File(['a'], 'a.txt'), new File(['b'], 'b.txt')]);
  store.getState().doUpload();
  expect(store.getState().uploadOpen).toBe(false);
  await flush();
  await flush();
  expect(calls.map((c) => c.method + ' ' + c.url)).toEqual(['POST /api/courses/c1/files', 'POST /api/courses/c1/files']);
  expect(store.getState().uploads.map((f) => f.id)).toEqual(['n2', 'n1', 'f1']);
  expect(toasts).toContain('2개 파일을 올렸어요');
});

test('an oversized upload shows the size limit toast', async () => {
  reply = () => Response.json({ error: 'File too large' }, { status: 413 });
  const { store, toasts } = makeStore([]);
  store.getState().addPending([new File(['a'], 'a.bin')]);
  store.getState().doUpload();
  await flush();
  await flush();
  expect(store.getState().uploads).toEqual([]);
  expect(toasts).toEqual(['파일당 최대 5 MB까지 올릴 수 있어요']);
});

test('저장 공간 한도(413 Storage quota exceeded)는 한도 토스트 — 파일 상한 문구와 가른다', async () => {
  const { QUOTA_EXCEEDED } = await import('@/server/files-quota');
  reply = () => Response.json({ error: QUOTA_EXCEEDED }, { status: 413 });
  const { store, toasts } = makeStore([]);
  store.getState().addPending([new File(['a'], 'a.bin')]);
  store.getState().doUpload();
  await flush();
  await flush();
  expect(toasts).toEqual(['저장 공간 한도를 넘었어요']);

  const deckStore = makeStore([], deck);
  deckStore.store.getState().addPdf([new File(['%PDF-'], '교안.pdf')]);
  await flush();
  await flush();
  expect(deckStore.toasts).toEqual(['저장 공간 한도를 넘었어요']);
  expect(deckStore.store.getState().csSlide).toEqual(deck);
});

test('클라이언트의 한도 오류 문자열이 서버 상수와 같다', async () => {
  const { QUOTA_EXCEEDED } = await import('@/server/files-quota');
  const ctx = await import('@/lib/course/actions/ctx');
  expect(ctx.QUOTA_EXCEEDED).toBe(QUOTA_EXCEEDED);
});

test('removing the deck file from the list also clears the course slides', async () => {
  reply = (m) => (m === 'GET' ? Response.json({ inkLoss: null }) : Response.json({ ok: true }));
  const { store } = makeStore([item('d1', '교안.pdf', 'slides'), item('f1', 'a.csv')], deck);
  store.getState().removeFile(store.getState().uploads[0]);
  store.getState().askOk();
  await flush();
  expect(calls).toEqual([{ method: 'GET', url: '/api/courses/c1/slides/ink-loss' }, { method: 'DELETE', url: '/api/courses/c1/files/d1' }]);
  expect(store.getState().csSlide).toBeNull();
  expect(store.getState().uploads.map((f) => f.id)).toEqual(['f1']);
});

test('a failed delete keeps the file', async () => {
  reply = () => Response.json({ error: 'Forbidden' }, { status: 403 });
  const { store, toasts } = makeStore([item('f1', 'a.csv')]);
  store.getState().removeFile(store.getState().uploads[0]);
  store.getState().askOk();
  await flush();
  expect(store.getState().uploads.length).toBe(1);
  expect(toasts).toEqual(['자료를 관리할 권한이 없어요']);
});

test('addPdf replaces the deck from the server reply; a rejected PDF restores the previous deck', async () => {
  const { store, toasts } = makeStore([item('d1', '교안.pdf', 'slides')], deck);
  reply = (m) => (m === 'GET' ? Response.json({ inkLoss: null }) : Response.json({ error: 'Only PDF files can be used as slides' }, { status: 400 }));
  store.getState().addPdf([new File(['x'], '가짜.pdf')]);
  await flush();
  await flush();
  expect(store.getState().csSlide).toEqual(deck);
  expect(toasts).toEqual(['PDF 파일만 올릴 수 있어요']);

  reply = (m) => m === 'GET' ? Response.json({ inkLoss: null }) : Response.json({ slide: { id: 'd2', name: '새.pdf', pages: 0, size: '2 KB', date: '11월 3일' }, file: item('d2', '새.pdf', 'slides'), replaced: 'd1' }, { status: 201 });
  store.getState().patch({ page: 7 });
  store.getState().addPdf([new File(['%PDF-'], '새.pdf')]);
  await flush();
  await flush();
  expect(store.getState().csSlide!.id).toBe('d2');
  expect(store.getState().page).toBe(1);
  expect(store.getState().uploads.map((f) => f.id)).toEqual(['d2']);
  expect(toasts[1]).toBe('교안을 새 파일로 바꿨어요');
});

test('nextPage stops at the PDF page count', () => {
  const { store } = makeStore([], { ...deck, pages: 2 });
  store.getState().nextPage();
  store.getState().nextPage();
  store.getState().nextPage();
  expect(store.getState().page).toBe(2);
});

// ── 교안 바꾸기·지우기 전 판서 삭제 확인 ──────────────────────────────────────

const LOSS = { sharedStrokes: 12, personalStrokes: 30, personalPeople: 4 };

test('addPdf: 판서가 있으면 확인 창(개수 포함) 전에는 올리지 않고, 확인하면 confirmInkLoss 로 올린다', async () => {
  reply = (m) => m === 'GET' ? Response.json({ inkLoss: LOSS })
    : Response.json({ slide: { id: 'd2', name: '새.pdf', pages: 0, size: '1 KB', date: '11월 3일' }, file: item('d2', '새.pdf', 'slides'), replaced: 'd1' }, { status: 201 });
  const { store } = makeStore([item('d1', '교안.pdf', 'slides')], deck);
  store.getState().addPdf([new File(['%PDF-'], '새.pdf')]);
  await flush();
  const ask = store.getState().ask!;
  expect(ask.text).toContain('새 교안을 올리면 지금 교안의 판서가 모두 지워져요 — 공유 판서 12획, 교육생 개인 필기 4명');
  expect(calls.map((c) => c.method)).toEqual(['GET']);
  expect(store.getState().csSlide).toEqual(deck);
  store.getState().askOk();
  await flush();
  await flush();
  expect(calls.map((c) => c.method + ' ' + c.url)).toEqual(['GET /api/courses/c1/slides/ink-loss', 'POST /api/courses/c1/slides?confirmInkLoss=true']);
  expect(store.getState().csSlide!.id).toBe('d2');
});

test('addPdf: 확인 창에서 취소하면 아무것도 올리지 않는다', async () => {
  reply = () => Response.json({ inkLoss: LOSS });
  const { store } = makeStore([item('d1', '교안.pdf', 'slides')], deck);
  store.getState().addPdf([new File(['%PDF-'], '새.pdf')]);
  await flush();
  store.getState().askCancel();
  await flush();
  expect(calls.map((c) => c.method)).toEqual(['GET']);
  expect(store.getState().csSlide).toEqual(deck);
});

test('addPdf: 처음 올리는 교안은 확인 없이 바로 올린다(개수 조회도 없음)', async () => {
  reply = () => Response.json({ slide: { id: 'd1', name: '교안.pdf', pages: 0, size: '1 KB', date: '11월 3일' }, file: item('d1', '교안.pdf', 'slides'), replaced: null }, { status: 201 });
  const { store } = makeStore([], null);
  store.getState().addPdf([new File(['%PDF-'], '교안.pdf')]);
  await flush();
  await flush();
  expect(calls.map((c) => c.method + ' ' + c.url)).toEqual(['POST /api/courses/c1/slides']);
});

test('addPdf: 서버가 409 + 개수로 막으면(그 사이 판서가 생김) 개수를 보여 주고 확인 뒤 다시 올린다', async () => {
  let n = 0;
  reply = (m) => {
    if (m === 'GET') return Response.json({ inkLoss: null });
    return n++ === 0 ? Response.json({ error: 'x', inkLoss: LOSS }, { status: 409 })
      : Response.json({ slide: { id: 'd2', name: '새.pdf', pages: 0, size: '1 KB', date: '11월 3일' }, file: item('d2', '새.pdf', 'slides'), replaced: 'd1' }, { status: 201 });
  };
  const { store } = makeStore([item('d1', '교안.pdf', 'slides')], deck);
  store.getState().addPdf([new File(['%PDF-'], '새.pdf')]);
  await flush();
  await flush();
  expect(store.getState().csSlide).toEqual(deck);
  expect(store.getState().ask!.text).toContain('공유 판서 12획, 교육생 개인 필기 4명');
  store.getState().askOk();
  await flush();
  await flush();
  expect(calls.at(-1)).toEqual({ method: 'POST', url: '/api/courses/c1/slides?confirmInkLoss=true' });
  expect(store.getState().csSlide!.id).toBe('d2');
});

test('removeSlide: 판서가 있으면 개수를 보여 주고 confirmInkLoss 로 지운다', async () => {
  reply = (m) => (m === 'GET' ? Response.json({ inkLoss: LOSS }) : Response.json({ ok: true }));
  const { store } = makeStore([item('d1', '교안.pdf', 'slides')], deck);
  store.getState().removeSlide();
  store.getState().askOk();
  await flush();
  expect(store.getState().ask!.text).toContain('교안을 삭제하면 지금 교안의 판서가 모두 지워져요 — 공유 판서 12획, 교육생 개인 필기 4명');
  expect(calls.map((c) => c.method)).toEqual(['GET']);
  store.getState().askOk();
  await flush();
  await flush();
  expect(calls.at(-1)).toEqual({ method: 'DELETE', url: '/api/courses/c1/slides?confirmInkLoss=true' });
  expect(store.getState().csSlide).toBeNull();
});

test('removeFile: 지금 교안 파일이면 판서 확인을 한 번 더, 일반 자료는 개수 조회 없음', async () => {
  reply = (m) => (m === 'GET' ? Response.json({ inkLoss: LOSS }) : Response.json({ ok: true }));
  const { store } = makeStore([item('d1', '교안.pdf', 'slides'), item('f1', 'a.csv')], deck);
  store.getState().removeFile(store.getState().uploads[1]);
  store.getState().askOk();
  await flush();
  expect(calls).toEqual([{ method: 'DELETE', url: '/api/courses/c1/files/f1' }]);
  calls.length = 0;
  store.getState().removeFile(store.getState().uploads[0]);
  store.getState().askOk();
  await flush();
  expect(store.getState().ask!.text).toContain('공유 판서 12획');
  store.getState().askOk();
  await flush();
  await flush();
  expect(calls.at(-1)).toEqual({ method: 'DELETE', url: '/api/courses/c1/files/d1?confirmInkLoss=true' });
});
