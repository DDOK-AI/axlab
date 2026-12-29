import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { withTempDb } from './helpers/db';
import { RESERVED_ENV, RESERVED_ENV_PREFIXES } from '@/lib/course/env';

// 과정 환경 변수(spec F3): 이름 규칙·예약·개수·크기 상한, keep(가려진 채 저장해도 값 유지), reveal 은 강사만,
// 디스크엔 암호문만, 감사에는 이름 목록만, 저장하면 course 프레임 알림.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
const notify = vi.fn();
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: (id: string) => notify(id) }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const E = await import('@/server/course-env');
const { CourseError } = await import('@/server/courses');
const envRoute = await import('@/app/api/courses/[id]/env/route');
const { eq } = await import('drizzle-orm');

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
getDb().insert(schema.courses).values({ id: 'c2', name: 'c2', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
member('c1', 's1', 'learner');
member('c2', 't2', 'instructor');

const V = (userId: string, name = userId) => ({ userId, name, kind: 'account' as const });
const T1 = V('t1', '김강사');
const status = (fn: () => unknown): number | 'ok' => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    if (e instanceof CourseError) return e.status;
    throw e;
  }
};
const messageOf = (fn: () => unknown): string => {
  try {
    fn();
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};
const audits = () => getDb().select().from(schema.auditEvents).all();

beforeEach(() => {
  getDb().delete(schema.courseEnv).run();
  getDb().delete(schema.auditEvents).run();
  getDb().update(schema.courses).set({ openaiCompat: false }).run();
  notify.mockClear();
});

describe('저장·조회', () => {
  test('왕복 — 순서 유지, 목록은 값 없이, reveal 은 값까지', () => {
    E.saveEnv(T1, 'c1', [{ name: 'DB_URL', value: 'postgres://x' }, { name: 'MODEL', value: 'gpt-4o-mini' }]);
    expect(E.getEnv(T1, 'c1')).toEqual([{ name: 'DB_URL', hasValue: true }, { name: 'MODEL', hasValue: true }]);
    expect(E.getEnv(T1, 'c1', { reveal: true })).toEqual([{ name: 'DB_URL', hasValue: true, value: 'postgres://x' }, { name: 'MODEL', hasValue: true, value: 'gpt-4o-mini' }]);
    expect(E.courseEnvValues('c1')).toEqual({ DB_URL: 'postgres://x', MODEL: 'gpt-4o-mini' });
  });

  test('디스크(DB)에는 암호문만', () => {
    E.saveEnv(T1, 'c1', [{ name: 'SECRET_THING', value: 'plain-value-123' }]);
    const r = getDb().select().from(schema.courseEnv).where(eq(schema.courseEnv.courseId, 'c1')).get()!;
    expect(r.valueEnc.startsWith('v1:')).toBe(true);
    expect(r.valueEnc).not.toContain('plain-value-123');
  });

  test('목록에 없는 이름은 지운다', () => {
    E.saveEnv(T1, 'c1', [{ name: 'A', value: '1' }, { name: 'B', value: '2' }]);
    E.saveEnv(T1, 'c1', [{ name: 'B', keep: true }]);
    expect(E.getEnv(T1, 'c1', { reveal: true })).toEqual([{ name: 'B', hasValue: true, value: '2' }]);
    E.saveEnv(T1, 'c1', []);
    expect(E.getEnv(T1, 'c1')).toEqual([]);
  });

  test('다른 과정 값은 섞이지 않는다', () => {
    E.saveEnv(T1, 'c1', [{ name: 'A', value: '1' }]);
    E.saveEnv(V('t2'), 'c2', [{ name: 'A', value: '2' }]);
    expect(E.courseEnvValues('c1')).toEqual({ A: '1' });
    expect(E.courseEnvValues('c2')).toEqual({ A: '2' });
  });
});

describe('keep — 값 생략 + keep 이면 기존 값 유지', () => {
  test('가려진 채 다시 저장해도 값이 남는다, 순서·이름 추가는 반영', () => {
    E.saveEnv(T1, 'c1', [{ name: 'A', value: 'alpha' }, { name: 'B', value: 'beta' }]);
    E.saveEnv(T1, 'c1', [{ name: 'B', keep: true }, { name: 'C', value: 'gamma' }, { name: 'A', keep: true }]);
    expect(E.getEnv(T1, 'c1', { reveal: true }).map((r) => [r.name, r.value])).toEqual([['B', 'beta'], ['C', 'gamma'], ['A', 'alpha']]);
  });

  test('저장된 적 없는 이름의 keep 은 400(값을 다시 넣어야 함)', () => {
    expect(messageOf(() => E.saveEnv(T1, 'c1', [{ name: 'NEW', keep: true }]))).toBe('Env value must be entered again');
  });

  test('값도 keep 도 없으면 400', () => {
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'A' }]))).toBe(400);
  });

  test('서버 비밀값이 바뀌어 풀 수 없는 값: hasValue false, keep 은 400, 새 값은 저장된다', () => {
    const orig = process.env.AXLAB_SECRET;
    process.env.AXLAB_SECRET = 'secret-one';
    try {
      E.saveEnv(T1, 'c1', [{ name: 'A', value: 'alpha' }]);
      process.env.AXLAB_SECRET = 'secret-two';
      expect(E.getEnv(T1, 'c1', { reveal: true })).toEqual([{ name: 'A', hasValue: false }]);
      expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'A', keep: true }]))).toBe(400);
      E.saveEnv(T1, 'c1', [{ name: 'A', value: 'again' }]);
      expect(E.getEnv(T1, 'c1', { reveal: true })).toEqual([{ name: 'A', hasValue: true, value: 'again' }]);
    } finally {
      if (orig === undefined) delete process.env.AXLAB_SECRET;
      else process.env.AXLAB_SECRET = orig;
    }
  });
});

describe('검사', () => {
  test.each([['lower'], ['1ABC'], ['A-B'], ['A B'], [''], ['A'.repeat(65)], ['한글']])('이름 규칙 위반 %s → 400', (name) => {
    expect(messageOf(() => E.saveEnv(T1, 'c1', [{ name, value: 'x' }]))).toBe('Invalid env name');
  });

  test('접두사만 비슷한 평범한 이름은 허용', () => {
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'MY_UV_THING', value: '1' }, { name: 'PY_VERSION_HINT', value: '2' }, { name: 'LDAP_HOST', value: '3' }]))).toBe('ok');
  });

  test('이름 규칙 경계: _X, 64자 허용', () => {
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: '_X', value: '1' }, { name: 'A'.repeat(64), value: '2' }]))).toBe('ok');
  });

  test.each([
    ['PATH'], ['HOME'], ['OPENROUTER_API_KEY'], ['AXLAB_TOKEN'], ['AXLAB_ANYTHING'], ['VIRTUAL_ENV'], ['NODE_OPTIONS'],
    // 설치기·인터프리터·로더·IDE 설정(접두사)
    ['UV_INDEX_URL'], ['UV_EXTRA_INDEX_URL'], ['PIP_INDEX_URL'], ['PIP_EXTRA_INDEX_URL'], ['PYTHONPATH'], ['PYTHONSTARTUP'], ['PYTHONHOME'],
    ['LD_PRELOAD'], ['LD_LIBRARY_PATH'], ['DYLD_INSERT_LIBRARIES'], ['JUPYTER_TOKEN'], ['JUPYTER_CONFIG_DIR'], ['CONDA_PREFIX'],
  ])('예약 이름 %s → 400', (name) => {
    expect(messageOf(() => E.saveEnv(T1, 'c1', [{ name, value: 'x' }]))).toBe('Reserved env name');
  });

  test('OPENAI_* 는 OpenAI 호환 옵션이 켜져 있을 때만 예약', () => {
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'OPENAI_API_KEY', value: 'x' }]))).toBe('ok');
    getDb().update(schema.courses).set({ openaiCompat: true }).where(eq(schema.courses.id, 'c1')).run();
    expect(messageOf(() => E.saveEnv(T1, 'c1', [{ name: 'OPENAI_API_KEY', value: 'x' }]))).toBe('Reserved env name');
    expect(E.RESERVED_ENV).toContain('PATH');
  });

  test('예약 이름은 client 가 막는 이름과 같은 목록(tests/fixtures/reserved-env.json) — 저장은 되는데 PC 에서 조용히 빠지는 이름이 없다', () => {
    const fx = JSON.parse(readFileSync(new URL('./fixtures/reserved-env.json', import.meta.url), 'utf8')) as { names: string[]; prefixes: string[] };
    expect([...RESERVED_ENV].sort()).toEqual([...fx.names].sort());
    expect([...RESERVED_ENV_PREFIXES].sort()).toEqual([...fx.prefixes].sort());
    for (const name of ['TERM', 'TZ', 'LOGNAME', 'IPYTHONDIR', 'HISTFILE', 'LC_ALL', 'OS', 'USERNAME', 'COMPUTERNAME', 'COMSPEC']) {
      expect(messageOf(() => E.saveEnv(T1, 'c1', [{ name, value: 'x' }]))).toBe('Reserved env name');
    }
  });

  test('이름이 겹치면 400', () => {
    expect(messageOf(() => E.saveEnv(T1, 'c1', [{ name: 'A', value: '1' }, { name: 'A', value: '2' }]))).toBe('Duplicate env name');
  });

  test('50개까지, 51개는 400', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `V${i}`, value: 'x' }));
    expect(status(() => E.saveEnv(T1, 'c1', rows(50)))).toBe('ok');
    expect(status(() => E.saveEnv(T1, 'c1', rows(51)))).toBe(400);
  });

  test('값 4KB(UTF-8 바이트)까지, 넘으면 413', () => {
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'A', value: 'x'.repeat(4096) }]))).toBe('ok');
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'A', value: 'x'.repeat(4097) }]))).toBe(413);
    // 한글은 3바이트 — 1366자 = 4098바이트
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'A', value: '가'.repeat(1366) }]))).toBe(413);
  });

  test('이름+값 합계 64KB 넘으면 413', () => {
    const rows = Array.from({ length: 16 }, (_, i) => ({ name: `V${i}`, value: 'x'.repeat(4090) }));
    expect(status(() => E.saveEnv(T1, 'c1', rows))).toBe('ok');
    rows.push({ name: 'V16', value: 'x'.repeat(100) });
    expect(messageOf(() => E.saveEnv(T1, 'c1', rows))).toBe('Env vars too large in total');
  });

  test('값 모양: 문자열 아님·NUL 은 400, 실패하면 이전 값 그대로', () => {
    E.saveEnv(T1, 'c1', [{ name: 'A', value: 'keep-me' }]);
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'A', value: 5 as unknown as string }]))).toBe(400);
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'A', value: 'a\0b' }]))).toBe(400);
    expect(status(() => E.saveEnv(T1, 'c1', 'nope' as unknown as []))).toBe(400);
    expect(E.courseEnvValues('c1')).toEqual({ A: 'keep-me' });
  });
});

describe('권한', () => {
  test('목록: 강사·보조강사, 교육생·남의 과정 403', () => {
    expect(status(() => E.getEnv(T1, 'c1'))).toBe('ok');
    expect(status(() => E.getEnv(V('a1'), 'c1'))).toBe('ok');
    expect(status(() => E.getEnv(V('s1'), 'c1'))).toBe(403);
    expect(status(() => E.getEnv(V('t2'), 'c1'))).toBe(403);
  });

  test('값 보기는 감사에 이름만 남긴다(course.env_revealed), 목록 조회는 남기지 않는다', () => {
    E.saveEnv(T1, 'c1', [{ name: 'SECRET_ONE', value: 'reveal-value-zzz' }]);
    const rows = () => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, 'course.env_revealed')).all();
    const before = rows().length;
    E.getEnv(T1, 'c1');
    expect(rows()).toHaveLength(before);
    E.getEnv(T1, 'c1', { reveal: true, ip: '10.0.0.9' });
    const got = rows();
    expect(got).toHaveLength(before + 1);
    const last = got[got.length - 1];
    expect(JSON.parse(last.meta!)).toEqual({ names: ['SECRET_ONE'] });
    expect(last.ip).toBe('10.0.0.9');
    expect(JSON.stringify(last)).not.toContain('reveal-value-zzz');
  });

  test('reveal 은 강사만', () => {
    expect(status(() => E.getEnv(T1, 'c1', { reveal: true }))).toBe('ok');
    expect(status(() => E.getEnv(V('a1'), 'c1', { reveal: true }))).toBe(403);
    expect(status(() => E.getEnv(V('s1'), 'c1', { reveal: true }))).toBe(403);
  });

  test('저장은 강사만', () => {
    for (const u of ['a1', 's1', 't2']) expect(status(() => E.saveEnv(V(u), 'c1', [{ name: 'A', value: '1' }]))).toBe(403);
    expect(E.getEnv(T1, 'c1')).toEqual([]);
  });
});

describe('감사·알림', () => {
  test('course.env_saved 한 건 — meta 는 이름 목록만, 값은 어디에도 없음', () => {
    E.saveEnv(T1, 'c1', [{ name: 'OPENAI_KEY_ALT', value: 'sk-or-v1-supersecretvalue' }, { name: 'MODEL', value: 'my-plain-model-value' }], { ip: '10.0.0.9' });
    const rows = audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'course.env_saved', courseId: 'c1', actorUserId: 't1', ip: '10.0.0.9', targetType: 'course', targetId: 'c1' });
    expect(JSON.parse(rows[0].meta!)).toEqual({ names: ['OPENAI_KEY_ALT', 'MODEL'] });
    const dump = JSON.stringify(rows[0]);
    expect(dump).not.toContain('supersecretvalue');
    expect(dump).not.toContain('my-plain-model-value');
  });

  test('저장하면 그 과정으로 notifyCourseChanged, 실패하면 기록·알림 없음', () => {
    E.saveEnv(T1, 'c1', [{ name: 'A', value: '1' }]);
    expect(notify).toHaveBeenCalledWith('c1');
    notify.mockClear();
    getDb().delete(schema.auditEvents).run();
    expect(status(() => E.saveEnv(T1, 'c1', [{ name: 'PATH', value: '1' }]))).toBe(400);
    expect(notify).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });
});

describe('라우트', () => {
  const BASE = 'http://10.0.0.5:3000';
  const p = { params: Promise.resolve({ id: 'c1' }) };
  const as = (userId: string | null) => {
    current = userId ? V(userId) : null;
  };
  const put = (body: unknown, origin = BASE) =>
    envRoute.PUT(new Request(BASE + '/api/courses/c1/env', { method: 'PUT', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) }), p);

  test('PUT → 응답은 값 없음, GET ?reveal=1 은 강사만 값, no-store', async () => {
    as('t1');
    const r = await put({ env: [{ name: 'A', value: 'route-secret-value' }] });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain('route-secret-value');
    expect(JSON.parse(text)).toEqual({ env: [{ name: 'A', hasValue: true }] });

    const g = await envRoute.GET(new Request(BASE + '/api/courses/c1/env?reveal=1'), p);
    expect(g.headers.get('cache-control')).toBe('no-store');
    expect(await g.json()).toEqual({ env: [{ name: 'A', hasValue: true, value: 'route-secret-value' }] });

    as('a1');
    expect((await envRoute.GET(new Request(BASE + '/api/courses/c1/env?reveal=1'), p)).status).toBe(403);
    const plain = await envRoute.GET(new Request(BASE + '/api/courses/c1/env'), p);
    expect(await plain.text()).not.toContain('route-secret-value');
  });

  test('로그인 없음 401, 다른 출처 403, 본문 틀림 400', async () => {
    as(null);
    expect((await envRoute.GET(new Request(BASE + '/api/courses/c1/env'), p)).status).toBe(401);
    as('t1');
    expect((await put({ env: [] }, 'http://evil.example')).status).toBe(403);
    expect((await put({ nope: 1 })).status).toBe(400);
  });
});
