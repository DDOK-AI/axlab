import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 실습 패키지(spec F5): 요구사항 검사 표, 묶음별 최종 목록(plan Global Constraints 고정 버전), 저장·권한·감사·알림, 과정 PATCH ide 와 같은 칸.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
const notify = vi.fn();
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: (id: string) => notify(id) }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const P = await import('@/server/practice');
const C = await import('@/server/courses');
const PL = await import('@/lib/course/practice');
const A = await import('@/server/audit');
const practiceRoute = await import('@/app/api/courses/[id]/practice/route');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
addUser('a1', '보조', 'learner');
addUser('s1', '학생', 'learner');
const member = (courseId: string, userId: string, role: 'instructor' | 'assistant' | 'learner') =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms: [] }).run();
getDb().insert(schema.courses).values({ id: 'c1', name: 'c1', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
member('c1', 's1', 'learner');
member('c1', 't2', 'learner');

const V = (userId: string, name = userId) => ({ userId, name, kind: 'account' as const });
const T1 = V('t1', '김강사');
const status = (fn: () => unknown): number | 'ok' => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    if (e instanceof C.CourseError) return e.status;
    throw e;
  }
};
const audits = () => getDb().select().from(schema.auditEvents).all();

beforeEach(() => {
  getDb().update(schema.courses).set({ practicePreset: 'base', practiceExtra: [], ide: 'jupyter' }).run();
  getDb().delete(schema.auditEvents).run();
  notify.mockClear();
});

describe('validateRequirement', () => {
  test.each([
    ['pandas>=2'],
    ['scikit-learn==1.9.1'],
    ['foo[bar]~=1.0'],
    ['requests'],
    ['numpy>=2,<3'],
    ['foo[bar, baz] >= 1.0, != 1.2.*'],
    ['  torch==2.6.0  '],
    ['zope.interface'],
    ['pkg===1.0'],
  ])('허용 %s', (line) => {
    expect(P.validateRequirement(line)).toBe(line.trim());
  });

  test.each([
    ['-e .'],
    ['git+https://github.com/x/y.git'],
    ['./pkg'],
    ['../pkg'],
    ['/abs/pkg'],
    ['C:\\pkg'],
    ['--index-url x'],
    ['--extra-index-url https://x'],
    ['-r requirements.txt'],
    ['pkg @ https://example.com/pkg.whl'],
    ['pkg@https://example.com/pkg.whl'],
    ['https://example.com/pkg.whl'],
    ['pkg; python_version < "3.12"'],
    ['pkg>=1 --hash=sha256:abc'],
    ['pkg==1.0 && rm -rf /'],
    [''],
    ['   '],
    ['-pkg'],
    ['pkg>='],
    ['a'.repeat(201)],
    // 압축·휠 파일 이름 — uv/pip 가 로컬 파일 경로로 읽는다
    ['foo.tar.gz'],
    ['pkg.zip'],
    ['foo-1.0-py3-none-any.whl'],
    ['FOO.WHL'],
    ['foo.tgz'],
    ['foo.tar'],
    ['foo.tar.bz2'],
    ['foo.tar.xz'],
    ['Foo.Tar.Gz'],
    // ipykernel 은 묶음 고정 버전만
    ['ipykernel'],
    ['ipykernel<6'],
    ['IPyKernel==6.29.5'],
  ])('거부 %s', (line) => {
    expect(P.validateRequirement(line)).toBeNull();
  });
});

describe('resolvePackages — 묶음별(Global Constraints 고정 버전)', () => {
  test.each([
    ['base', ['ipykernel==7.4.0']],
    ['data', ['ipykernel==7.4.0', 'pandas==3.0.6', 'numpy==2.4.6', 'matplotlib==3.11.2', 'seaborn==0.13.2']],
    ['ml', ['ipykernel==7.4.0', 'scikit-learn==1.9.1', 'pandas==3.0.6', 'numpy==2.4.6', 'matplotlib==3.11.2']],
    ['web', ['ipykernel==7.4.0', 'requests==2.34.2', 'beautifulsoup4==4.15.0']],
    ['none', []],
  ] as const)('%s', (preset, want) => {
    expect(P.resolvePackages({ preset, extra: [] })).toEqual(want);
  });

  test('직접 추가는 뒤에 붙고, 묶음의 같은 패키지(PEP 503 이름)를 대신한다', () => {
    expect(P.resolvePackages({ preset: 'data', extra: ['Pandas>=2', 'httpx==0.28.1'] })).toEqual([
      'ipykernel==7.4.0', 'numpy==2.4.6', 'matplotlib==3.11.2', 'seaborn==0.13.2', 'Pandas>=2', 'httpx==0.28.1',
    ]);
    expect(P.resolvePackages({ preset: 'web', extra: ['beautifulsoup4==4.15.0'] })).toEqual(['ipykernel==7.4.0', 'requests==2.34.2', 'beautifulsoup4==4.15.0']);
  });

  test('ipykernel 은 직접 추가로 바뀌지 않는다(늘 7.4.0), 문구 구분', () => {
    expect(P.resolvePackages({ preset: 'base', extra: ['ipykernel<6', 'httpx'] })).toEqual(['ipykernel==7.4.0', 'httpx']);
    const { requirementProblem } = PL;
    expect(requirementProblem('ipykernel>=6')).toBe('kernel');
    expect(requirementProblem('foo.whl')).toBe('format');
    expect(requirementProblem('pandas')).toBeNull();
  });

  test('none 은 직접 추가가 있어도 설치 안 함', () => {
    expect(P.resolvePackages({ preset: 'none', extra: ['pandas'] })).toEqual([]);
  });
});

describe('getPractice / savePractice', () => {
  test('기본값 — 새 과정은 base·빈 목록·jupyter', () => {
    getDb().insert(schema.courses).values({ id: 'fresh', name: 'f', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
    expect(P.getPractice('fresh')).toEqual({ ide: 'jupyter', preset: 'base', extra: [] });
    expect(status(() => P.getPractice('nope'))).toBe(404);
  });

  test('저장 → 조회, 빈 줄은 빼고 같은 줄은 하나만', () => {
    const got = P.savePractice(T1, 'c1', { preset: 'ml', extra: ['torch==2.6.0', '', '  ', 'torch==2.6.0', ' httpx '] });
    expect(got).toEqual({ ide: 'jupyter', preset: 'ml', extra: ['torch==2.6.0', 'httpx'] });
    expect(P.getPractice('c1')).toEqual(got);
  });

  test('준 칸만 바꾼다', () => {
    P.savePractice(T1, 'c1', { preset: 'web', extra: ['httpx'] });
    P.savePractice(T1, 'c1', { extra: ['httpx', 'rich'] });
    expect(P.getPractice('c1')).toEqual({ ide: 'jupyter', preset: 'web', extra: ['httpx', 'rich'] });
  });

  test('IDE 는 과정 PATCH 한 길만 — savePractice 로 오면 400, PATCH 는 course.practice_saved {ide} + 알림(바뀔 때만)', async () => {
    expect(status(() => P.savePractice(T1, 'c1', { ide: 'vscode' }))).toBe(400);
    expect(P.getPractice('c1').ide).toBe('jupyter');
    const by = A.auditBy(T1, new Headers());
    await C.updateCourse('c1', { ide: 'vscode' }, by);
    expect(P.getPractice('c1').ide).toBe('vscode');
    const rows = audits();
    expect(rows.map((r) => r.action)).toEqual(['course.practice_saved']);
    expect(JSON.parse(rows[0].meta!)).toEqual({ ide: 'vscode' });
    expect(notify).toHaveBeenCalledWith('c1');
    notify.mockClear();
    await C.updateCourse('c1', { ide: 'vscode' }, by);
    await C.updateCourse('c1', { basic: { name: 'c1 새 이름' } }, by);
    expect(notify).not.toHaveBeenCalled();
    expect(audits().map((r) => r.action)).toEqual(['course.practice_saved', 'course.settings']);
    getDb().update(schema.courses).set({ name: 'c1' }).run();
  });

  test('getPracticeFor: 강사·보조강사, 교육생 403', () => {
    expect(P.getPracticeFor(V('a1'), 'c1').preset).toBe('base');
    expect(status(() => P.getPracticeFor(V('s1'), 'c1'))).toBe(403);
  });

  test('틀린 값은 400 — 묶음·요구사항·50줄 초과, 그대로 남는다', () => {
    P.savePractice(T1, 'c1', { preset: 'data', extra: ['httpx'] });
    expect(status(() => P.savePractice(T1, 'c1', { preset: 'gpu' }))).toBe(400);
    expect(status(() => P.savePractice(T1, 'c1', { extra: 'pandas' }))).toBe(400);
    expect(status(() => P.savePractice(T1, 'c1', { extra: ['-e .'] }))).toBe(400);
    expect(status(() => P.savePractice(T1, 'c1', { extra: [1] }))).toBe(400);
    expect(status(() => P.savePractice(T1, 'c1', { extra: Array.from({ length: 51 }, (_, i) => `pkg${i}`) }))).toBe(400);
    expect(status(() => P.savePractice(T1, 'c1', { extra: Array.from({ length: 50 }, (_, i) => `pkg${i}`) }))).toBe('ok');
    expect(P.getPractice('c1').preset).toBe('data');
  });

  test('틀린 요구사항 문구에 그 줄이 나온다', () => {
    try {
      P.savePractice(T1, 'c1', { extra: ['pandas', 'pkg @ https://x/y.whl'] });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toBe('Invalid requirement: pkg @ https://x/y.whl');
    }
    try {
      P.savePractice(T1, 'c1', { extra: ['ipykernel<6'] });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toBe(P.KERNEL_FIXED);
    }
  });

  test('저장은 강사만', () => {
    for (const u of ['a1', 's1', 't2']) expect(status(() => P.savePractice(V(u), 'c1', { preset: 'ml' }))).toBe(403);
    expect(P.getPractice('c1').preset).toBe('base');
  });
});

describe('감사·알림', () => {
  test('바뀌면 course.practice_saved 한 건(바뀐 칸 이름) + 알림, 그대로면 없음', () => {
    P.savePractice(T1, 'c1', { preset: 'ml', extra: ['httpx'] }, { ip: '10.0.0.9' });
    const rows = audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'course.practice_saved', courseId: 'c1', actorUserId: 't1', ip: '10.0.0.9' });
    expect(JSON.parse(rows[0].meta!)).toEqual({ changed: ['preset', 'extra'], preset: 'ml', extraCount: 1 });
    expect(notify).toHaveBeenCalledWith('c1');

    notify.mockClear();
    P.savePractice(T1, 'c1', { preset: 'ml', extra: ['httpx'] });
    expect(audits()).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('라우트', () => {
  const BASE = 'http://10.0.0.5:3000';
  const p = { params: Promise.resolve({ id: 'c1' }) };
  const as = (userId: string | null) => {
    current = userId ? V(userId) : null;
  };
  const put = (body: unknown, origin = BASE) =>
    practiceRoute.PUT(new Request(BASE + '/api/courses/c1/practice', { method: 'PUT', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) }), p);

  test('PUT·GET, 권한·출처·본문', async () => {
    as('t1');
    const r = await put({ preset: 'web', extra: ['httpx'] });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ practice: { ide: 'jupyter', preset: 'web', extra: ['httpx'] } });
    expect((await put({ extra: ['./pkg'] })).status).toBe(400);
    expect((await put({ preset: 'ml' }, 'http://evil.example')).status).toBe(403);
    as('a1');
    expect((await practiceRoute.GET(new Request(BASE + '/api/courses/c1/practice'), p)).status).toBe(200);
    expect((await put({ preset: 'ml' })).status).toBe(403);
    as('s1');
    expect((await practiceRoute.GET(new Request(BASE + '/api/courses/c1/practice'), p)).status).toBe(403);
    as(null);
    expect((await practiceRoute.GET(new Request(BASE + '/api/courses/c1/practice'), p)).status).toBe(401);
  });
});
