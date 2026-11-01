import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const oneRoute = await import('@/app/api/courses/[id]/route');
const { assertSameOrigin } = await import('@/server/origin-guard');

const now = new Date();
getDb().insert(schema.users).values({ id: 't1', name: '김강사', email: 't1@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'instructor', isAnonymous: false }).run();
current = { userId: 't1', name: 't1', kind: 'account' };
const course = C.createCourse('t1', { name: '딥러닝 입문', startDate: '2026-11-02', endDate: '2026-11-20' } as never);

const patch = (headers: Record<string, string> = {}) =>
  oneRoute.PATCH(
    new Request('http://10.0.0.5:3000/api/courses/' + course.id, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ name: '바뀐 이름' }),
    }),
    { params: Promise.resolve({ id: course.id }) },
  );

afterEach(() => {
  delete process.env.AXLAB_PUBLIC_URL;
  delete process.env.AXLAB_TRUST_PROXY;
});

test('실습 출처(다른 포트)에서 온 과정 PATCH 는 403, 바뀌지 않는다', async () => {
  const res = await patch({ origin: 'http://10.0.0.5:3001' });
  expect(res.status).toBe(403);
  expect(((await res.json()) as { error: string }).error).toBe('Cross-origin request');
  expect(C.getCourseForViewer(course.id, 't1')?.course.name).toBe('딥러닝 입문');
});

test('같은 출처 · Origin 없음(비브라우저)은 통과', async () => {
  expect((await patch({ origin: 'http://10.0.0.5:3000' })).status).toBe(200);
  expect((await patch()).status).toBe(200);
});

test('AXLAB_PUBLIC_URL 출처는 통과, 하위 도메인 형제는 403', async () => {
  process.env.AXLAB_PUBLIC_URL = 'https://axlab.example.com';
  expect((await patch({ origin: 'https://axlab.example.com' })).status).toBe(200);
  expect((await patch({ origin: 'https://lab.example.com' })).status).toBe(403);
});

test('Origin: null(샌드박스 iframe 등)은 403', async () => {
  expect((await patch({ origin: 'null' })).status).toBe(403);
});

test('x-forwarded-proto 는 AXLAB_TRUST_PROXY 일 때만 믿는다', () => {
  const r = (h: Record<string, string>) => new Request('http://lms.example.com/x', { method: 'POST', headers: h });
  const h = { host: 'lms.example.com', origin: 'https://lms.example.com', 'x-forwarded-proto': 'https' };
  expect(() => assertSameOrigin(r(h))).toThrow('Cross-origin request');
  process.env.AXLAB_TRUST_PROXY = 'true';
  expect(() => assertSameOrigin(r(h))).not.toThrow();
});

// 상태 변경 라우트 전수 검사: POST/PUT/PATCH/DELETE 핸들러마다 첫머리에서 가드를 부른다(/api/auth 는 Better Auth 자체 검사).
test('모든 변경 라우트 핸들러가 rejectCrossOrigin 을 부른다', () => {
  const root = join(process.cwd(), 'src/app/api');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n === 'route.ts') files.push(p);
    }
  };
  walk(root);
  const handlerRe = /^export\s+(?:async\s+function|const|function)\s+(POST|PUT|PATCH|DELETE)\b/gm;
  const reexportRe = /^export\s*(?:\{[^}]*\b(?:POST|PUT|PATCH|DELETE)\b[^}]*\}|\*)/m;
  const topExportRe = /^export\s/gm;
  let checked = 0;
  for (const f of files) {
    const rel = relative(root, f);
    if (rel.startsWith('auth/')) continue;
    const src = readFileSync(f, 'utf8');
    expect(reexportRe.test(src), `${rel}: 변경 메서드를 분석할 수 없는 형태로 export`).toBe(false);
    for (const m of src.matchAll(handlerRe)) {
      const start = m.index!;
      topExportRe.lastIndex = start + 1;
      const next = topExportRe.exec(src);
      const slice = src.slice(start, next ? next.index : src.length);
      const g = slice.indexOf('rejectCrossOrigin(');
      expect(g, `${rel} ${m[1]}: 가드 없음`).toBeGreaterThan(-1);
      for (const later of ['getViewerOrNull', 'readJson', 'receiveFile', 'await ']) {
        const i = slice.indexOf(later);
        if (i !== -1) expect(g, `${rel} ${m[1]}: 가드가 ${later} 보다 먼저여야 함`).toBeLessThan(i);
      }
      checked++;
    }
  }
  expect(checked).toBeGreaterThanOrEqual(19);
});
