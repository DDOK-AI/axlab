import { afterEach, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import ContentSection from '@/components/course/settings/ContentSection';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi, type CreateCourseStoreOpts } from '@/lib/course/store';

// 과정 설정 · 실습 자료 카드: XHR 업로드 진행률 → 묶는 중 → 서버 결과, 오류 문구, 지우기(DELETE), 강사 아닌 스태프는 내려받기만.
const make = (o: Partial<CreateCourseStoreOpts> = {}) =>
  createCourseStore({
    viewerRole: 'staff', initialTab: 'settings', courseId: 'c1', canEditCourse: true,
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    ...o,
  });
const DTO = { version: 2, sha256: 'ab'.repeat(32), size: 2048, fileCount: 3, createdAt: Date.UTC(2026, 10, 2, 1, 5), by: '나' };

// 가짜 XHR: send 하면 진행률 50% → 본문 끝 → 응답
type Step = (x: FakeXhr) => void;
class FakeXhr {
  static last: FakeXhr | null = null;
  static reply: { status: number; body: unknown } = { status: 201, body: {} };
  static onSend: Step | null = null;
  method = '';
  url = '';
  withCredentials = false;
  status = 0;
  responseText = '';
  sent: FormData | null = null;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null; onload: (() => void) | null } = { onprogress: null, onload: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open(m: string, u: string) { this.method = m; this.url = u; }
  send(fd: FormData) {
    this.sent = fd;
    FakeXhr.last = this;
    if (FakeXhr.onSend) FakeXhr.onSend(this);
  }
  finish() {
    this.status = FakeXhr.reply.status;
    this.responseText = JSON.stringify(FakeXhr.reply.body);
    this.onload?.();
  }
}
afterEach(() => vi.unstubAllGlobals());

test('올리기: 실제 진행률(업로드 중 50%) → 묶는 중 → 서버 결과로 카드, setInterval 없음', async () => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  const s = make();
  const seen: unknown[] = [];
  FakeXhr.reply = { status: 201, body: { materials: DTO } };
  FakeXhr.onSend = (x) => {
    x.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
    seen.push({ ...s.getState().envJob });
    x.upload.onload?.();
    seen.push({ ...s.getState().envJob });
    x.finish();
  };
  const files = [new File(['a'], 'a.py'), new File(['b'], 'b.csv')];
  const spy = vi.spyOn(globalThis, 'setInterval');
  await s.getState().uploadMaterials(files);
  expect(spy).not.toHaveBeenCalled();
  expect(FakeXhr.last!.method + ' ' + FakeXhr.last!.url).toBe('POST /api/courses/c1/materials');
  expect(FakeXhr.last!.sent!.getAll('file').map((f) => (f as File).name)).toEqual(['a.py', 'b.csv']);
  expect(seen).toEqual([
    { name: '2개 파일', count: 2, size: 2, progress: 50, stage: 'upload' },
    { name: '2개 파일', count: 2, size: 2, progress: 100, stage: 'convert' },
  ]);
  expect(s.getState().envJob).toBeNull();
  expect(s.getState().csPkg).toMatchObject({ file: 'materials.tar.gz', files: 3, size: '2 KB', by: '나' });
  expect(s.getState().toast).toBe('파일 3개를 tar.gz로 묶어 실습 자료를 바꿨어요');
});

test('올리기 실패: 서버 문구 → 화면 문구, 카드는 그대로', async () => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  FakeXhr.onSend = (x) => x.finish();
  const cases: Array<[number, string, string]> = [
    [413, 'Storage quota exceeded', '과정 저장 공간이 모자라요. 쓰지 않는 자료를 지운 뒤 다시 올려 주세요'],
    [413, 'File too large', '파일이 너무 커요. 한 번에 200MB까지 올릴 수 있고, zip 은 풀었을 때 1GB까지예요'],
    [400, 'Materials zip has an unsafe path', 'zip 안에 쓸 수 없는 경로(../, 절대 경로, 링크)가 있어요'],
    [400, 'Too many files', '파일은 5,000개까지 묶을 수 있어요'],
    [400, 'Duplicate file names', '이름이 겹치는 파일이 있어요'],
    [403, 'Forbidden', '실습 자료를 바꿀 권한이 없어요'],
  ];
  for (const [status, error, text] of cases) {
    const s = make({ materials: DTO });
    FakeXhr.reply = { status, body: { error } };
    await s.getState().uploadMaterials([new File(['x'], 'x.zip')]);
    expect(s.getState().toast).toBe(text);
    expect(s.getState().csPkg).toMatchObject({ files: 3 });
    expect(s.getState().envJob).toBeNull();
  }
});

test('지우기: 확인 → DELETE → 카드 비움', async () => {
  const calls: string[] = [];
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push((init.method ?? 'GET') + ' ' + url);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  const s = make({ materials: DTO });
  s.getState().removePkg();
  s.getState().askOk();
  await new Promise((r) => setTimeout(r, 40));
  expect(calls).toEqual(['DELETE /api/courses/c1/materials?version=2']);
  expect(s.getState().csPkg).toBeNull();
  expect(s.getState().toast).toBe('실습 자료를 삭제했어요');
});

test('지우기 409(그 사이 새 버전) → 안내, 카드는 그대로 · 서버 한국어 안내는 그대로 보인다', async () => {
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Materials changed' }), { status: 409 }));
  const s = make({ materials: DTO });
  s.getState().removePkg();
  s.getState().askOk();
  await new Promise((r) => setTimeout(r, 40));
  expect(s.getState().toast).toBe('그 사이 실습 자료가 바뀌었어요. 화면을 새로 고친 뒤 다시 확인해 주세요');
  expect(s.getState().csPkg).toMatchObject({ version: 2 });
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  FakeXhr.onSend = (x) => x.finish();
  FakeXhr.reply = { status: 400, body: { error: '대소문자나 글자 조합만 다른 같은 이름이 있어요: "A.txt" · "a.txt"' } };
  await s.getState().uploadMaterials([new File(['x'], 'A.txt'), new File(['y'], 'a.txt')]);
  expect(s.getState().toast).toBe('대소문자나 글자 조합만 다른 같은 이름이 있어요: "A.txt" · "a.txt"');
});

test('카드: 강사는 내려받기·교체·삭제, 보조강사(편집 불가)는 내려받기만', () => {
  const html = (o: Partial<CreateCourseStoreOpts>) => renderToString(createElement(CourseStoreProvider as (p: { store: CourseStoreApi }) => ReactNode, { store: make(o) }, createElement(ContentSection)));
  const staff = html({ materials: DTO });
  expect(staff).toContain('href="/api/courses/c1/materials?download=1"');
  expect(staff.replace(/<!-- -->/g, '')).toContain('파일 3개 · 2 KB · 11월 2일 10:05 · 나');
  expect(staff).toContain('교체');
  const assist = html({ materials: DTO, canEditCourse: false });
  expect(assist).toContain('materials?download=1');
  expect(assist).not.toContain('>삭제<');
  expect(html({ canEditCourse: false })).toContain('아직 실습 자료가 없어요');
});
