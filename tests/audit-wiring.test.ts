import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

// 기존 기능 → 감사 기록 연결(spec F7): 대표 경로마다 라우트로 불러 정확한 action 으로 한 건 남는지, 비밀값이 없는지.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
vi.spyOn(console, 'warn').mockImplementation(() => {});

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const A = await import('@/server/audit');
const D = await import('@/server/devices');
const coursesRoute = await import('@/app/api/courses/route');
const courseRoute = await import('@/app/api/courses/[id]/route');
const membersRoute = await import('@/app/api/courses/[id]/members/route');
const memberRoute = await import('@/app/api/courses/[id]/members/[userId]/route');
const filesRoute = await import('@/app/api/courses/[id]/files/route');
const fileRoute = await import('@/app/api/courses/[id]/files/[fileId]/route');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const quizzesRoute = await import('@/app/api/courses/[id]/quizzes/route');
const quizRoute = await import('@/app/api/courses/[id]/quizzes/[quizId]/route');
const pairRoute = await import('@/app/api/devices/pair/route');
const seatRoute = await import('@/app/api/courses/[id]/seats/[labId]/route');
const auditRoute = await import('@/app/api/courses/[id]/audit/route');
const csvRoute = await import('@/app/api/courses/[id]/audit.csv/route');
const adminRoute = await import('@/app/api/admin/audit/route');
const joinRoute = await import('@/app/api/courses/join/route');
const C = await import('@/server/courses');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner', isOwner = false) {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind, isOwner }).run();
}
addUser('owner', '관리자', 'instructor', true);
addUser('t1', '김강사', 'instructor');

const BASE = 'http://10.0.0.5:3000';
const as = (userId: string | null, name = userId ?? '') => {
  current = userId ? { userId, name, kind: 'account' } : null;
};
const req = (path: string, method = 'GET', body?: unknown) =>
  new Request(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const p = <T extends Record<string, string>>(o: T) => ({ params: Promise.resolve(o) });
const { sql } = await import('drizzle-orm');
// 기록한 순서(rowid) — 같은 밀리초에 여러 건이 남아도 순서가 흔들리지 않게
const rows = () => getDb().select().from(schema.auditEvents).orderBy(sql`rowid`).all();
const actions = () => rows().map((r) => r.action);
const clear = () => getDb().delete(schema.auditEvents).run();

let cid = '';
beforeEach(() => clear());

describe('과정', () => {
  test('만들기 → course.create 한 건', async () => {
    as('t1', '김강사');
    const res = await coursesRoute.POST(req('/api/courses', 'POST', { name: '딥러닝 입문', startDate: '2026-11-02', endDate: '2026-11-20' }));
    expect(res.status).toBe(201);
    cid = ((await res.json()) as { course: { id: string } }).course.id;
    const [r] = rows();
    expect(rows()).toHaveLength(1);
    expect(r).toMatchObject({ action: 'course.create', actorUserId: 't1', actorLabel: '김강사', actorKind: 'instructor', courseId: cid, targetType: 'course', targetId: cid, ip: 'local' });
  });

  test('설정 바꾸기: 실제로 바뀐 칸 이름만(값 없음) course.settings, PIN → course.pin_reissue, 입장 비밀번호 → course.entry_password', async () => {
    as('t1', '김강사');
    const patch = (body: unknown) => courseRoute.PATCH(req(`/api/courses/${cid}`, 'PATCH', body), p({ id: cid }));
    expect((await patch({ basic: { name: '딥러닝 심화', startDate: '2026-11-02' }, features: { chat: false, quiz: true } })).status).toBe(200);
    expect(actions()).toEqual(['course.settings']);
    const meta = JSON.parse(rows()[0].meta!);
    // 시작 날짜·quiz 는 그대로라 빠진다
    expect(meta).toEqual({ changed: ['basic.name', 'features.chat'] });
    expect(rows()[0].meta).not.toContain('심화');

    clear();
    expect((await patch({ entry: { password: '4821' } })).status).toBe(200);
    expect((await patch({ entry: { regenPin: true } })).status).toBe(200);
    expect(actions()).toEqual(['course.entry_password', 'course.pin_reissue']);
    // id·시각(숫자)에 우연히 같은 숫자가 들어갈 수 있어 글이 들어가는 칸만 본다
    expect(JSON.stringify(rows().map((x) => [x.summary, x.meta]))).not.toMatch(/4821|scrypt/);

    // 아무것도 안 바뀌면 남기지 않는다
    clear();
    expect((await patch({ basic: { name: '딥러닝 심화' } })).status).toBe(200);
    expect(actions()).toEqual([]);
    // 거절된 요청도 남기지 않는다
    expect((await patch({ basic: { name: '' } })).status).toBe(400);
    expect(actions()).toEqual([]);
  });
});

describe('명단', () => {
  test('교육생 등록·보조강사 추가 → roster.add, 비밀번호 초기화 → auth.password_reset, 내보내기 → roster.remove (비밀번호는 없음)', async () => {
    as('t1', '김강사');
    const add = await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { name: '홍길동', password: 'secret77' }), p({ id: cid }));
    expect(add.status).toBe(201);
    const sid = ((await add.json()) as { student: { id: string } }).student.id;
    const asg = await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { role: 'assistant', name: '이보조', email: 'lee@example.com', perms: ['quiz'], password: 'secret88' }), p({ id: cid }));
    expect(asg.status).toBe(201);
    const aid = ((await asg.json()) as { assist: { id: string } }).assist.id;
    const reset = await memberRoute.PATCH(req(`/api/courses/${cid}/members/${sid}`, 'PATCH', { password: 'newpass99' }), p({ id: cid, userId: sid }));
    expect(reset.status).toBe(200);
    expect((await memberRoute.DELETE(req(`/api/courses/${cid}/members/${sid}`, 'DELETE'), p({ id: cid, userId: sid }))).status).toBe(200);
    expect((await memberRoute.DELETE(req(`/api/courses/${cid}/members/${aid}`, 'DELETE'), p({ id: cid, userId: aid }))).status).toBe(200);
    const r = rows();
    expect(r.map((x) => [x.action, x.targetId])).toEqual([
      ['roster.add', sid],
      ['roster.add', aid],
      ['auth.password_reset', sid],
      ['roster.remove', sid],
      ['roster.remove', aid],
    ]);
    expect(r.every((x) => x.courseId === cid)).toBe(true);
    expect(JSON.parse(r[1].meta!)).toEqual({ role: 'assistant', perms: ['quiz'], existing: false });
    expect(r[3].summary).toBe('교육생 홍길동 님을 명단에서 뺐어요');
    expect(JSON.stringify(r)).not.toMatch(/secret77|secret88|newpass99/);
  });
});

describe('자료·교안', () => {
  test('자료 올리기·지우기 → files.upload·files.delete, 교안 올리기·지우기 → slides.upload·slides.delete', async () => {
    as('t1', '김강사');
    const up = await filesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/files?folder=data`, 'data.csv', 'a,b\n1,2\n'), p({ id: cid }));
    expect(up.status).toBe(201);
    const fid = ((await up.json()) as { file: { id: string } }).file.id;
    expect((await fileRoute.DELETE(req(`/api/courses/${cid}/files/${fid}`, 'DELETE'), p({ id: cid, fileId: fid }))).status).toBe(200);
    const pdf = '%PDF-1.4\n%%EOF\n';
    expect((await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/slides`, 'week1.pdf', pdf), p({ id: cid }))).status).toBe(201);
    // 교안 바꾸기: 이전 교안을 지우는 서버 안 호출은 따로 남지 않는다(replaced 로 표시)
    expect((await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/slides`, 'week2.pdf', pdf), p({ id: cid }))).status).toBe(201);
    expect((await slidesRoute.DELETE(req(`/api/courses/${cid}/slides`, 'DELETE'), p({ id: cid }))).status).toBe(200);
    const r = rows();
    expect(r.map((x) => x.action)).toEqual(['files.upload', 'files.delete', 'slides.upload', 'slides.upload', 'slides.delete']);
    expect(r[0].summary).toBe('자료 "data.csv"을(를) 올렸어요');
    expect(JSON.parse(r[3].meta!)).toEqual({ kind: 'pdf', replaced: true });
  });
});

describe('퀴즈', () => {
  test('공개(visible false→true) → quiz.publish, 다시 비공개 → quiz.close, 그 밖의 저장은 남지 않는다', async () => {
    as('t1', '김강사');
    const body = { title: '1주차', start: '2026-11-02T09:00', end: '2026-11-02T18:00', questions: [{ type: 'mc', prompt: '1+1?', options: ['1', '2'], answer: 1 }] };
    const made = await quizzesRoute.POST(req(`/api/courses/${cid}/quizzes`, 'POST', body), p({ id: cid }));
    expect(made.status).toBe(201);
    const qid = ((await made.json()) as { quiz: { id: string } }).quiz.id;
    const patch = (b: unknown) => quizRoute.PATCH(req(`/api/courses/${cid}/quizzes/${qid}`, 'PATCH', b), p({ id: cid, quizId: qid }));
    expect((await patch({ visible: true })).status).toBe(200);
    expect((await patch({ title: '1주차 퀴즈' })).status).toBe(200);
    expect((await patch({ visible: false })).status).toBe(200);
    expect(rows().map((x) => [x.action, x.targetId])).toEqual([
      ['quiz.publish', qid],
      ['quiz.close', qid],
    ]);
  });
});

describe('자리', () => {
  test('착석 → seat.sit(앉은 사람), 강사 폐기 → seat.discard(앉아 있던 사람 표시)', async () => {
    addUser('s9', '학생9', 'learner');
    getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's9', role: 'learner' }).run();
    const dev = D.registerDevice({ name: '3번 자리', hostname: 'PC-03', os: 'windows', ide: 'jupyter' }, { ip: 'local' });
    as('s9', '학생9');
    expect((await pairRoute.POST(req('/api/devices/pair', 'POST', { code: dev.pairCode, courseId: cid }))).status).toBe(200);
    as('t1', '김강사');
    expect((await seatRoute.DELETE(req(`/api/courses/${cid}/seats/${dev.labId}`, 'DELETE'), p({ id: cid, labId: dev.labId }))).status).toBe(200);
    const r = rows();
    expect(r.map((x) => [x.action, x.actorUserId, x.targetId, x.courseId])).toEqual([
      ['seat.sit', 's9', dev.labId, cid],
      ['seat.discard', 't1', dev.labId, cid],
    ]);
    expect(r[0].actorKind).toBe('learner');
    expect(r[0].summary).toBe('자리 "3번 자리"에 앉았어요');
    expect(r[1].summary).toBe('자리 "3번 자리"를 폐기했어요 (학생9 님)');
  });
});

describe('PIN 입장', () => {
  test('성공 → auth.pin_join(익명·닉네임, 과정 범위), 틀린 입장 비밀번호 → auth.pin_failed(입력값 없음, IP 하나 1분에 한 줄), 없는 PIN → 서버 범위', async () => {
    C.resetPinFailAudit();
    C.joinLimiter.reset();
    as('t1');
    await courseRoute.PATCH(req(`/api/courses/${cid}`, 'PATCH', { entry: { pin: '135790', password: '2468' } }), p({ id: cid }));
    clear();
    const anon = (id: string) => {
      const now = new Date();
      getDb().insert(schema.users).values({ id, name: 'Anonymous', email: `${id}@anon.invalid`, createdAt: now, updatedAt: now, isAnonymous: true }).run();
      current = { userId: id, name: 'Anonymous', kind: 'anonymous' };
    };
    const join = (body: unknown) => joinRoute.POST(req('/api/courses/join', 'POST', body));
    anon('anon1');
    expect((await join({ pin: '135790', password: '0000', nick: '길동' })).status).toBe(403);
    expect((await join({ pin: '135790', password: '1111', nick: '길동' })).status).toBe(403);
    expect((await join({ pin: '999999', password: '1111' })).status).toBe(403);
    expect((await join({ pin: '135790', password: '2468', nick: '길동' })).status).toBe(200);
    const r = rows();
    // 실패는 IP('local') 하나라 1분에 한 줄 — 두 번째·없는 PIN 실패는 묶였다
    expect(r.map((x) => [x.action, x.courseId, x.actorKind, x.actorLabel])).toEqual([
      ['auth.pin_failed', cid, 'anonymous', 'Anonymous'],
      ['auth.pin_join', cid, 'anonymous', '길동'],
    ]);
    // 입력한 PIN·비밀번호는 사람이 쓴 칸(summary·meta·이름·대상)에 없다 — 무작위 id(UUID)·시각은 숫자가 우연히 겹칠 수 있어 빼고 본다
    const written = r.map((x) => ({ summary: x.summary, meta: x.meta, actorLabel: x.actorLabel, targetType: x.targetType }));
    expect(JSON.stringify(written)).not.toMatch(/0000|1111|135790|2468/);
    // 1분 묶음이 풀리면 없는 PIN 실패는 서버 범위(과정 없음)로
    C.resetPinFailAudit();
    expect((await join({ pin: '999999', password: '1111' })).status).toBe(403);
    expect(rows().at(-1)).toMatchObject({ action: 'auth.pin_failed', courseId: null, targetId: null });
    C.joinLimiter.reset();
  });
});

describe('감사 기록 보기·CSV', () => {
  test('과정 감사 API: 강사만(학습자 403·로그인 없음 401), 필터·형식 오류 400', async () => {
    A.recordAudit({ actor: { userId: 't1', name: '김강사', kind: 'account' }, courseId: cid, action: 'course.settings', targetType: 'course', summary: '설정' });
    A.recordAudit({ actor: { userId: 't1', name: '김강사', kind: 'account' }, courseId: cid, action: 'quiz.publish', targetType: 'quiz', summary: '공개' });
    as('t1');
    const ok = await auditRoute.GET(req(`/api/courses/${cid}/audit?action=quiz.publish`), p({ id: cid }));
    expect(ok.status).toBe(200);
    const data = (await ok.json()) as { items: Array<{ action: string }>; next: string | null };
    expect(data.items.map((i) => i.action)).toEqual(['quiz.publish']);
    expect((await auditRoute.GET(req(`/api/courses/${cid}/audit?from=abc`), p({ id: cid }))).status).toBe(400);
    as('s9');
    expect((await auditRoute.GET(req(`/api/courses/${cid}/audit`), p({ id: cid }))).status).toBe(403);
    expect((await csvRoute.GET(req(`/api/courses/${cid}/audit.csv`), p({ id: cid }))).status).toBe(403);
    as(null);
    expect((await auditRoute.GET(req(`/api/courses/${cid}/audit`), p({ id: cid }))).status).toBe(401);
    // 보조강사도 403(감사 기록은 그 과정 강사만)
    addUser('a9', '보조9', 'learner');
    getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 'a9', role: 'assistant', perms: ['quiz', 'files', 'students', 'notice'] }).run();
    as('a9');
    expect((await auditRoute.GET(req(`/api/courses/${cid}/audit`), p({ id: cid }))).status).toBe(403);
    expect((await csvRoute.GET(req(`/api/courses/${cid}/audit.csv`), p({ id: cid }))).status).toBe(403);
  });

  test('CSV 상한: 20,000줄을 넘으면 거기까지 + 마지막 줄 안내, x-axlab-truncated: 1', async () => {
    const now = Date.now();
    const values = Array.from({ length: A.AUDIT_CSV_MAX_ROWS + 1 }, (_, i) => ({
      at: now - i, actorUserId: 't1', actorLabel: '김강사', actorKind: 'instructor' as const, courseId: cid, action: 'files.upload', targetType: 'file', summary: '줄 ' + i,
    }));
    const db = getDb();
    db.transaction((tx) => {
      for (let i = 0; i < values.length; i += 500) tx.insert(schema.auditEvents).values(values.slice(i, i + 500)).run();
    });
    as('t1');
    const res = await csvRoute.GET(req(`/api/courses/${cid}/audit.csv`), p({ id: cid }));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-axlab-truncated')).toBe('1');
    const lines = (await res.text()).split('\r\n');
    // 머리글 + 20,000줄 + 안내 + 끝 빈 줄
    expect(lines).toHaveLength(A.AUDIT_CSV_MAX_ROWS + 3);
    expect(lines[A.AUDIT_CSV_MAX_ROWS]).toMatch(/,줄 19999$/);
    expect(lines[A.AUDIT_CSV_MAX_ROWS + 1]).toBe('"… 20,000줄까지만 내보냈어요. 기간을 좁혀 다시 내보내 주세요"');
    clear();
    // 상한 안이면 표시·안내 없음
    A.recordAudit({ actor: { userId: 't1', name: '김강사', kind: 'account' }, courseId: cid, action: 'files.upload', targetType: 'file', summary: '하나' });
    const small = await csvRoute.GET(req(`/api/courses/${cid}/audit.csv`), p({ id: cid }));
    expect(small.headers.get('x-axlab-truncated')).toBeNull();
    expect(await small.text()).not.toContain('까지만 내보냈어요');
  });

  test('CSV: UTF-8 BOM·한국어 머리글·수식 주입 방지(= + - @ 앞에 \')·따옴표 감싸기', async () => {
    const actor = (name: string) => ({ userId: 't1', name, kind: 'account' as const });
    A.recordAudit({ actor: actor('=HYPERLINK("http://x")'), courseId: cid, action: 'files.upload', targetType: 'file', summary: '+1 자료, "따옴표"' });
    A.recordAudit({ actor: actor('@SUM(A1)'), courseId: cid, action: 'files.delete', targetType: 'file', summary: '-2 지웠어요' });
    // 같은 밀리초면 순서가 id 로 갈린다 — 지우기를 1초 뒤로
    const { eq } = await import('drizzle-orm');
    const del = rows().find((x) => x.action === 'files.delete')!;
    getDb().update(schema.auditEvents).set({ at: del.at + 1000 }).where(eq(schema.auditEvents.id, del.id)).run();
    as('t1');
    const res = await csvRoute.GET(req(`/api/courses/${cid}/audit.csv`), p({ id: cid }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="audit-\d{4}-\d{2}-\d{2}\.csv"$/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes.slice(3));
    const lines = text.split('\r\n');
    expect(lines[0]).toBe('시각(KST),사람,구분,IP,동작,대상 종류,대상,내용');
    // 최신순: 지우기가 먼저
    expect(lines[1]).toMatch(/^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2},'@SUM\(A1\),강사,,자료 지우기,file,,'-2 지웠어요$/);
    expect(lines[2]).toMatch(/,"'=HYPERLINK\(""http:\/\/x""\)",강사,,자료 올리기,file,,"'\+1 자료, ""따옴표"""$/);
    expect(lines[3]).toBe('');
  });

  test('csvCell 표', () => {
    expect(A.csvCell('=1+1')).toBe("'=1+1");
    expect(A.csvCell('+82')).toBe("'+82");
    expect(A.csvCell('-x')).toBe("'-x");
    expect(A.csvCell('@x')).toBe("'@x");
    expect(A.csvCell('\tx')).toBe("'\tx");
    expect(A.csvCell('보통 글')).toBe('보통 글');
    expect(A.csvCell('a,b')).toBe('"a,b"');
    expect(A.csvCell('줄\n바꿈')).toBe('"줄\n바꿈"');
    expect(A.csvCell(null)).toBe('');
  });

  test('서버 감사 API: 서버 관리자만, 그 밖은 404', async () => {
    A.recordAudit({ actor: { userId: 'owner', name: '관리자', kind: 'account' }, action: 'auth.login', targetType: 'user', summary: '로그인했어요' });
    as('owner');
    const ok = await adminRoute.GET(req('/api/admin/audit'));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { items: Array<{ action: string }> }).items.map((i) => i.action)).toEqual(['auth.login']);
    as('t1');
    expect((await adminRoute.GET(req('/api/admin/audit'))).status).toBe(404);
    as(null);
    expect((await adminRoute.GET(req('/api/admin/audit'))).status).toBe(404);
  });

  test('/admin/audit 페이지: 서버 관리자가 아니면 notFound', async () => {
    const page = (await import('@/app/admin/audit/page')).default;
    for (const who of [null, 't1']) {
      as(who);
      await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining('404') });
    }
    as('owner');
    await expect(page()).resolves.toBeTruthy();
  });
});
