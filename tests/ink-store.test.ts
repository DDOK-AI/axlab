import { afterAll, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

// 판서 저장·권한·HTTP 읽기: 공유(강사·권한 보조강사만 쓰기) / 개인(본인만) / 교안 교체 / 기능 끄기 / 스키마 검증.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const INK = await import('@/server/ink');
const inkRoute = await import('@/app/api/courses/[id]/ink/route');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
for (const [id, k] of [['t1', 'instructor'], ['s1', 'learner'], ['s2', 'learner'], ['a1', 'learner'], ['a2', 'learner'], ['a3', 'learner'], ['out', 'learner']] as const) addUser(id, k);

const as = (userId: string) => {
  current = { userId, name: userId, kind: 'account' };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';
const BASE = 'http://10.0.0.5:3000';

async function newCourse() {
  const cid = C.createCourse('t1', { name: '파이썬', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  const m = (userId: string, role: 'learner' | 'assistant', perms?: Array<'files' | 'notice' | 'quiz'>) =>
    getDb().insert(schema.courseMembers).values({ courseId: cid, userId, role, perms: perms ?? null }).run();
  m('s1', 'learner');
  m('s2', 'learner');
  m('a1', 'assistant', ['files']);
  m('a2', 'assistant', ['notice']);
  m('a3', 'assistant', ['quiz']);
  as('t1');
  expect((await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/slides`, 'w1.pdf', PDF), ctx(cid))).status).toBe(201);
  return cid;
}

const pen = (extra: Record<string, unknown> = {}) => ({ tool: 'pen', kind: 'path', color: '#112233', pts: [[0.1, 0.1], [0.2, 0.2]], size: 1, ...extra });
const get = async (cid: string, page: number | string = 0) =>
  inkRoute.GET(new Request(`${BASE}/api/courses/${cid}/ink?page=${page}`), ctx(cid));
const BY = (userId: string) => ({ actor: { userId, name: userId, kind: 'account' as const } as never });
const status = (fn: () => unknown): number => {
  try {
    fn();
    return 200;
  } catch (e) {
    return (e as { status?: number }).status ?? 500;
  }
};

describe('권한', () => {
  test('학습자 공유 판서 쓰기·지우기·전체 지우기 → 403', async () => {
    const cid = await newCourse();
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'x1', stroke: pen() });
    expect(status(() => INK.addStroke(cid, 's1', { page: 0, shared: true, aspect: 0.75, strokeId: 'x2', stroke: pen() }))).toBe(403);
    expect(status(() => INK.eraseStroke(cid, 's1', { page: 0, shared: true, strokeId: 'x1' }))).toBe(403);
    expect(status(() => INK.clearPage(cid, 's1', { page: 0, shared: true }, BY('s1')))).toBe(403);
    expect(INK.listPage(cid, 's1', 0).shared.map((s) => s.strokeId)).toEqual(['x1']);
  });

  test('보조강사: files·notice 권한이면 공유 쓰기 가능, 그 밖은 403. 소속 아닌 사람은 읽기도 403', async () => {
    const cid = await newCourse();
    expect(status(() => INK.addStroke(cid, 'a1', { page: 0, shared: true, aspect: 0.75, strokeId: 'f', stroke: pen() }))).toBe(200);
    expect(status(() => INK.addStroke(cid, 'a2', { page: 0, shared: true, aspect: 0.75, strokeId: 'n', stroke: pen() }))).toBe(200);
    expect(status(() => INK.addStroke(cid, 'a3', { page: 0, shared: true, aspect: 0.75, strokeId: 'q', stroke: pen() }))).toBe(403);
    expect(status(() => INK.listPage(cid, 'out', 0))).toBe(403);
    as('out');
    expect((await get(cid)).status).toBe(403);
  });

  test('개인 필기는 본인만: 다른 학습자도 강사도 못 보고, 남의 것은 지울 수 없다', async () => {
    const cid = await newCourse();
    INK.addStroke(cid, 's1', { page: 0, shared: false, aspect: 0.75, strokeId: 'mine', stroke: pen({ color: '#ff0000' }) });
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'pub', stroke: pen() });
    expect(INK.listPage(cid, 's1', 0).mine.map((s) => s.strokeId)).toEqual(['mine']);
    for (const other of ['s2', 't1', 'a1']) {
      const r = INK.listPage(cid, other, 0);
      expect(r.mine.some((s) => s.strokeId === 'mine')).toBe(false);
      expect(r.shared.map((s) => s.strokeId)).toEqual(['pub']);
    }
    // HTTP 응답에도 남의 개인 필기가 없다
    as('t1');
    expect(JSON.stringify(await (await get(cid)).json())).not.toContain('#ff0000');
    // s2 가 같은 strokeId 로 지우려 해도 s2 층만 본다
    expect(INK.eraseStroke(cid, 's2', { page: 0, shared: false, strokeId: 'mine' })).toBe(false);
    expect(INK.clearPage(cid, 's2', { page: 0, shared: false }, BY('s2'))).toBe(0);
    expect(INK.listPage(cid, 's1', 0).mine).toHaveLength(1);
    // 강사의 공유 지우기는 개인 필기를 건드리지 않는다
    INK.clearPage(cid, 't1', { page: 0, shared: true }, BY('t1'));
    const after = INK.listPage(cid, 's1', 0);
    expect(after.shared).toHaveLength(0);
    expect(after.mine).toHaveLength(1);
    expect(INK.eraseStroke(cid, 's1', { page: 0, shared: false, strokeId: 'mine' })).toBe(true);
  });

  test('같은 strokeId 는 바꿔 쓴다(텍스트 수정) — 층이 다르면 서로 영향 없음', async () => {
    const cid = await newCourse();
    const t = (text: string) => ({ tool: 'text', kind: 'text', color: '#000', pts: [[0.1, 0.1]], text });
    INK.addStroke(cid, 't1', { page: 1, shared: true, aspect: 0.75, strokeId: 'same', stroke: t('가') });
    INK.addStroke(cid, 't1', { page: 1, shared: true, aspect: 0.75, strokeId: 'same', stroke: t('나') });
    INK.addStroke(cid, 't1', { page: 1, shared: false, aspect: 0.75, strokeId: 'same', stroke: t('개인') });
    const r = INK.listPage(cid, 't1', 1);
    expect(r.shared.map((s) => s.stroke.text)).toEqual(['나']);
    expect(r.mine.map((s) => s.stroke.text)).toEqual(['개인']);
  });
});

describe('교안·기능', () => {
  test('교안을 바꾸면 이전 판서는 보이지 않는다(교안 id 로 구분)', async () => {
    const cid = await newCourse();
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'old', stroke: pen() });
    INK.addStroke(cid, 's1', { page: 0, shared: false, aspect: 0.75, strokeId: 'oldmine', stroke: pen() });
    const before = INK.listPage(cid, 's1', 0);
    expect(before.shared).toHaveLength(1);
    as('t1');
    expect((await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/slides?confirmInkLoss=true`, 'w2.pdf', PDF), ctx(cid))).status).toBe(201);
    const after = INK.listPage(cid, 's1', 0);
    expect(after.deckFileId).not.toBe(before.deckFileId);
    expect(after.shared).toEqual([]);
    expect(after.mine).toEqual([]);
  });

  test('교안이 없으면 쓰기 404, 읽기는 빈 결과', () => {
    const cid = C.createCourse('t1', { name: '빈', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
    expect(status(() => INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'x', stroke: pen() }))).toBe(404);
    expect(INK.listPage(cid, 't1', 0)).toEqual({ deckFileId: null, page: 0, shared: [], mine: [] });
  });

  test('slides 기능이 꺼지면 학습자는 읽기·쓰기 모두 403, 강사는 그대로', async () => {
    const cid = await newCourse();
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'x', stroke: pen() });
    C.updateCourse(cid, { features: { slides: false } });
    expect(status(() => INK.listPage(cid, 's1', 0))).toBe(403);
    expect(status(() => INK.addStroke(cid, 's1', { page: 0, shared: false, aspect: 0.75, strokeId: 'y', stroke: pen() }))).toBe(403);
    as('s1');
    expect((await get(cid)).status).toBe(403);
    expect(status(() => INK.listPage(cid, 't1', 0))).toBe(200);
  });

  test('HTTP: 로그인 필요 401, page 형식 오류 400, 정상 응답 모양', async () => {
    const cid = await newCourse();
    INK.addStroke(cid, 't1', { page: 2, shared: true, aspect: 0.75, strokeId: 'x', stroke: pen() });
    current = null;
    expect((await get(cid)).status).toBe(401);
    as('s1');
    expect((await get(cid, 'abc')).status).toBe(400);
    expect((await get(cid, -1)).status).toBe(400);
    const r = await get(cid, 2);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { page: number; shared: Array<{ strokeId: string }>; mine: unknown[] };
    expect(body.page).toBe(2);
    expect(body.shared.map((s) => s.strokeId)).toEqual(['x']);
    expect(body.mine).toEqual([]);
  });
});

describe('스키마 검증', () => {
  const v = (stroke: unknown) => status(() => INK.validateStroke(stroke));
  const ok = (s: unknown) => expect(v(s)).toBe(200);
  const rej = (s: unknown) => expect(v(s)).toBe(400);

  test('정상 획 통과, 알 수 없는 키는 버린다', () => {
    ok(pen());
    ok({ tool: 'hl', kind: 'path', color: '#fa0', pts: [[0, 0]] });
    ok({ tool: 'line', kind: 'line', color: '#112233', pts: [[0, 0], [1, 0.75]] });
    ok({ tool: 'rect', kind: 'rect', color: '#112233', pts: [[0.1, 0.1], [0.5, 0.5]] });
    ok({ tool: 'text', kind: 'text', color: '#112233', pts: [[0.1, 0.1]], text: '안녕', fontSize: 24 });
    expect(INK.validateStroke({ ...pen(), evil: '<script>', id: 'zzz' })).not.toHaveProperty('evil');
    expect(INK.validateStroke({ ...pen(), id: 'zzz' })).not.toHaveProperty('id');
  });

  test('범위 밖 좌표 거부(x 0..1 = 쪽 폭, y 0..1 = 쪽 높이 — aspect 와 무관, 작은 오차만 허용)', () => {
    rej(pen({ pts: [[1.01, 0.1]] }));
    rej(pen({ pts: [[-0.01, 0.1]] }));
    rej(pen({ pts: [[0.1, 1.01]] }));
    rej(pen({ pts: [[0.1, -0.01]] }));
    ok(pen({ pts: [[1.001, 1.001]] }));
    // 16:9 쪽 아래쪽(높이의 89%) — y 를 aspect(0.5625)로 막으면 아래 절반에 못 그린다(학습 화면 브라우저 확인에서 찾음)
    ok(pen({ pts: [[0.17, 0.886]] }));
    ok(pen({ pts: [[0.5, 0.99]] }));
    rej(pen({ pts: [[0.5, 1.2]] }));
    rej(pen({ pts: [[Number.NaN, 0.1]] }));
    rej(pen({ pts: [['0.1', 0.1]] }));
    rej(pen({ pts: [[0.1, 0.1, 0.1]] }));
  });

  test('모르는 도구·도구/종류 불일치·지우개·선택 거부', () => {
    rej(pen({ tool: 'laser' }));
    rej(pen({ tool: 'eraser' }));
    rej(pen({ tool: 'select' }));
    rej(pen({ tool: '__proto__' }));
    rej(pen({ tool: 'toString' }));
    rej(pen({ kind: 'rect' }));
    rej({ tool: 'rect', kind: 'rect', color: '#000', pts: [[0, 0]] });
    rej({ tool: 'text', kind: 'text', color: '#000', pts: [[0, 0], [1, 1]], text: 'a' });
  });

  test('색 형식', () => {
    for (const c of ['red', 'rgb(0,0,0)', '#12345', '#gggggg', '#112233; x', 'url(x)', '', 5, null]) rej(pen({ color: c }));
    ok(pen({ color: '#ABCDEF' }));
  });

  test('점 5,000 초과·64KB 초과·점 0개 거부, 5,000 은 통과', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => [(i % 1000) / 1000, 0.5]);
    ok(pen({ pts: many(5000) }));
    rej(pen({ pts: many(5001) }));
    rej(pen({ pts: [] }));
    // 점은 5,000 이하지만 숫자가 길어 64KB 를 넘는 획
    const long = Array.from({ length: 5000 }, (_, i) => [0.123456789012345 + i / 1e9, 0.123456789012345]);
    rej(pen({ pts: long }));
  });

  test('텍스트: 500자 초과·빈 글·비텍스트에 text 거부, 크기 범위', () => {
    const t = (text: unknown, o: Record<string, unknown> = {}) => ({ tool: 'text', kind: 'text', color: '#000', pts: [[0.1, 0.1]], text, ...o });
    ok(t('a'.repeat(500)));
    rej(t('a'.repeat(501)));
    rej(t(''));
    rej(t(12));
    rej(t(undefined));
    rej(t('a', { fontSize: 1000 }));
    rej(pen({ text: 'x' }));
    rej(pen({ size: 100 }));
    rej(pen({ size: 0 }));
  });

  test('쓰기 경로: 스키마 위반·쪽·strokeId·aspect 오류 400 (권한 확인 뒤)', async () => {
    const cid = await newCourse();
    const w = (o: Record<string, unknown>) => status(() => INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 's', stroke: pen(), ...o } as never));
    expect(w({})).toBe(200);
    expect(w({ stroke: pen({ tool: 'laser' }) })).toBe(400);
    expect(w({ page: -1 })).toBe(400);
    expect(w({ page: 1.5 })).toBe(400);
    expect(w({ page: 10000 })).toBe(400);
    expect(w({ strokeId: '' })).toBe(400);
    expect(w({ strokeId: 'a b' })).toBe(400);
    expect(w({ strokeId: 'x'.repeat(65) })).toBe(400);
    expect(w({ aspect: 0 })).toBe(400);
    expect(w({ aspect: undefined })).toBe(400); // 기본값 없음
    expect(w({ aspect: '0.75' })).toBe(400);
    expect(w({ aspect: 99 })).toBe(400);
    // 위반 획은 저장되지 않았다
    expect(INK.listPage(cid, 't1', 0).shared).toHaveLength(1);
  });

  test('쪽·층당 획 수 상한 초과는 413', async () => {
    const cid = await newCourse();
    const db = getDb();
    const deck = db.select({ id: schema.courses.slideFileId }).from(schema.courses).where(eq(schema.courses.id, cid)).get()!.id!;
    db.insert(schema.annotations)
      .values(Array.from({ length: INK.INK_MAX_STROKES_PER_LAYER }, (_, i) => ({ courseId: cid, deckFileId: deck, page: 3, strokeId: 'b' + i, ownerId: null, data: pen() })))
      .run();
    expect(status(() => INK.addStroke(cid, 't1', { page: 3, shared: true, aspect: 0.75, strokeId: 'over', stroke: pen() }))).toBe(413);
    expect(status(() => INK.addStroke(cid, 't1', { page: 3, shared: true, aspect: 0.75, strokeId: 'b0', stroke: pen({ color: '#000' }) }))).toBe(200); // 바꿔 쓰기는 허용
  });
});

describe('감사', () => {
  test('공유 판서 쪽 지우기만 ink.clear_page 로 남고, 획 추가·개인 지우기는 안 남는다', async () => {
    const cid = await newCourse();
    const { auditBy } = await import('@/server/audit');
    const by = auditBy({ userId: 't1', name: 't1', kind: 'account' } as never, new Headers());
    const rows = () => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, 'ink.clear_page')).all().filter((r) => r.courseId === cid);
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'a', stroke: pen() });
    INK.addStroke(cid, 't1', { page: 0, shared: false, aspect: 0.75, strokeId: 'b', stroke: pen() });
    INK.clearPage(cid, 't1', { page: 0, shared: false }, by);
    expect(rows()).toHaveLength(0);
    expect(INK.clearPage(cid, 't1', { page: 0, shared: true }, by)).toBe(1);
    const r = rows();
    expect(r).toHaveLength(1);
    expect(r[0].courseId).toBe(cid);
    expect(JSON.parse(r[0].meta!)).toEqual({ page: 0, strokes: 1 });
  });
});

describe('보강(리뷰 1차)', () => {
  test('보조강사(files·notice)는 강사의 공유 획을 지우고 쪽을 지울 수 있다 / slides 꺼져도 보조강사는 가능', async () => {
    const cid = await newCourse();
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'k1', stroke: pen() });
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'k2', stroke: pen() });
    C.updateCourse(cid, { features: { slides: false } });
    expect(INK.eraseStroke(cid, 'a1', { page: 0, shared: true, strokeId: 'k1' })).toBe(true);
    expect(INK.clearPage(cid, 'a2', { page: 0, shared: true }, BY('a2'))).toBe(1);
    expect(status(() => INK.eraseStroke(cid, 'a3', { page: 0, shared: true, strokeId: 'k2' }))).toBe(403);
  });

  test('익명(PIN) 입장 수강생도 개인 필기는 본인만', async () => {
    const cid = await newCourse();
    const now = new Date();
    getDb().insert(schema.users).values({ id: 'anon1', name: '익명', email: 'anon1@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'learner' }).run();
    getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 'anon1', role: 'learner', perms: null }).run();
    INK.addStroke(cid, 'anon1', { page: 0, shared: false, aspect: 0.75, strokeId: 'z', stroke: pen() });
    expect(INK.listPage(cid, 'anon1', 0).mine).toHaveLength(1);
    expect(INK.listPage(cid, 's1', 0).mine).toHaveLength(0);
    expect(INK.listPage(cid, 't1', 0).mine).toHaveLength(0);
  });

  test('같은 (층·쪽·strokeId) 중복 삽입은 DB 가 막는다(유일 인덱스)', async () => {
    const cid = await newCourse();
    const db = getDb();
    const deck = db.select({ id: schema.courses.slideFileId }).from(schema.courses).where(eq(schema.courses.id, cid)).get()!.id!;
    const row = { courseId: cid, deckFileId: deck, page: 0, strokeId: 'dup', ownerId: null, ownerKey: '', data: pen() };
    db.insert(schema.annotations).values(row).run();
    expect(() => db.insert(schema.annotations).values(row).run()).toThrow();
    // 개인 층은 같은 strokeId 라도 공존
    db.insert(schema.annotations).values({ ...row, ownerId: 's1', ownerKey: 's1' }).run();
  });

  test('순서: 그린 순서대로 돌려준다(같은 밀리초여도)', async () => {
    const cid = await newCourse();
    const ids = Array.from({ length: 30 }, (_, i) => 'o' + i);
    for (const id of ids) INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: id, stroke: pen() });
    expect(INK.listPage(cid, 's1', 0).shared.map((s) => s.strokeId)).toEqual(ids);
  });

  test('쪽 지우기: 지울 게 없으면 감사 기록 없음', async () => {
    const cid = await newCourse();
    const n = () => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, 'ink.clear_page')).all().filter((r) => r.courseId === cid).length;
    expect(INK.clearPage(cid, 't1', { page: 5, shared: true }, BY('t1'))).toBe(0);
    expect(n()).toBe(0);
  });

  test('과정 총량 상한: 개인 20MB·공유 50MB 넘으면 413, 같은 획 바꿔 쓰기는 상한 계산에서 자기 몫을 뺀다', async () => {
    const cid = await newCourse();
    const db = getDb();
    const deck = db.select({ id: schema.courses.slideFileId }).from(schema.courses).where(eq(schema.courses.id, cid)).get()!.id!;
    const big = pen({ pts: Array.from({ length: 1000 }, (_, i) => [(i % 1000) / 1000, 0.5]) });
    const fill = (ownerId: string | null, bytes: number) => {
      const per = Buffer.byteLength(JSON.stringify(big));
      const n = Math.floor(bytes / per);
      const rows = Array.from({ length: n }, (_, i) => ({ courseId: cid, deckFileId: deck, page: 100 + (i % 50), strokeId: `f${ownerId}${i}`, ownerId, ownerKey: ownerId ?? '', data: big }));
      for (let i = 0; i < rows.length; i += 50) db.insert(schema.annotations).values(rows.slice(i, i + 50)).run();
    };
    fill('s1', INK.INK_MAX_PERSONAL_BYTES - 5000);
    expect(status(() => INK.addStroke(cid, 's1', { page: 0, shared: false, aspect: 0.75, strokeId: 'over', stroke: big }))).toBe(413);
    expect(status(() => INK.addStroke(cid, 's2', { page: 0, shared: false, aspect: 0.75, strokeId: 'ok', stroke: big }))).toBe(200); // 다른 사람은 따로
    fill(null, INK.INK_MAX_SHARED_BYTES - 5000);
    expect(status(() => INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'over', stroke: big }))).toBe(413);
    expect(status(() => INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'small', stroke: pen() }))).toBe(200);
  });

  test('교안을 바꾸면 이전 교안의 판서 행이 지워진다 / 명단에서 빠지면 그 사람의 개인 필기가 지워진다', async () => {
    const cid = await newCourse();
    const count = () => getDb().select().from(schema.annotations).where(eq(schema.annotations.courseId, cid)).all();
    INK.addStroke(cid, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'p', stroke: pen() });
    INK.addStroke(cid, 's1', { page: 0, shared: false, aspect: 0.75, strokeId: 'm1', stroke: pen() });
    INK.addStroke(cid, 's2', { page: 0, shared: false, aspect: 0.75, strokeId: 'm2', stroke: pen() });
    const { removeMember } = await import('@/server/roster');
    removeMember(cid, 's1', 'instructor');
    expect(count().map((r) => r.strokeId).sort()).toEqual(['m2', 'p']);
    as('t1');
    expect((await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/slides?confirmInkLoss=true`, 'w3.pdf', PDF), ctx(cid))).status).toBe(201);
    expect(count()).toEqual([]);
    const cid2 = await newCourse();
    INK.addStroke(cid2, 't1', { page: 0, shared: true, aspect: 0.75, strokeId: 'q', stroke: pen() });
    expect((await slidesRoute.DELETE(new Request(`${BASE}/api/courses/${cid2}/slides?confirmInkLoss=true`, { method: 'DELETE' }), ctx(cid2))).status).toBe(200);
    expect(getDb().select().from(schema.annotations).where(eq(schema.annotations.courseId, cid2)).all()).toEqual([]);
  });
});
