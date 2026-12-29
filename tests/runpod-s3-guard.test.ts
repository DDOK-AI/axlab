import { existsSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// S3 주소 SSRF 막기(src/server/runpod/s3.ts): 내부 대역 차단·https 필수·이름 풀이 결과 모두 검사·검사한 주소로 연결 고정(리바인딩)·
// 리다이렉트 안 따라감·저장할 때 검사·시험 전용 예외 AXLAB_S3_ALLOW_PRIVATE·연결 시험 오류는 한 문구(까닭은 로그).
const current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: () => {} }));

const tmp = withTempDb();
const G = await import('@/server/runpod/s3');
const S = await import('@/server/runpod/settings');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const { CourseError } = await import('@/server/courses');
const { flushLog } = await import('@/server/log');

const now = new Date();
getDb().insert(schema.users).values({ id: 't1', name: 't1', email: 't1@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'instructor' }).run();
getDb().insert(schema.courses).values({ id: 'c1', name: 'AI', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
getDb().insert(schema.courseMembers).values({ courseId: 'c1', userId: 't1', role: 'instructor', perms: [] }).run();
const T1 = { userId: 't1', name: 't1', kind: 'account' as const };

const servers: (Server | TcpServer)[] = [];
const listen = async <T extends Server | TcpServer>(s: T): Promise<number> => {
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
};

beforeEach(() => {
  delete process.env.AXLAB_S3_ALLOW_PRIVATE;
  G.setS3NetForTests(null);
});
afterEach(() => {
  G.setS3NetForTests(null);
  delete process.env.AXLAB_S3_ALLOW_PRIVATE;
});
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r()))));
  tmp.cleanup();
});

const cfg = (endpoint: string): import('@/server/runpod/s3').S3Config => ({
  endpoint, bucket: 'axlab-bucket', region: 'us-east-1', accessKeyId: 'GUARDACCESSKEY01', secretAccessKey: 'guard-secret-0123456789', pathStyle: true,
});
const rejectReason = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof G.S3EndpointError ? e.reason : `other: ${(e as Error).message}`;
  }
};

describe('차단 대역', () => {
  test.each([
    '127.0.0.1', '127.255.255.254', '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255',
    '192.168.0.1', '192.168.255.255', '100.64.0.1', '100.127.255.255', '169.254.169.254', '169.254.0.1', '224.0.0.1', '255.255.255.255',
    '192.0.2.10', '198.51.100.7', '203.0.113.200',
    '::1', '::', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1',
    '::7f00:1', '::a00:1', '2002:7f00:1::1', '2002:c0a8:1::1', 'fec0::1', 'feff::1', '64:ff9b::a00:1', '64:ff9b:1::1', '100::1', '2001::1', '2001:db8::1',
    'not-an-ip',
  ])('막음: %s', (ip) => {
    expect(G.isBlockedAddress(ip)).toBe(true);
  });

  test.each(['8.8.8.8', '52.216.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '169.253.0.1', '2606:4700::1111', '2a05:d014::1'])('통과: %s', (ip) => {
    expect(G.isBlockedAddress(ip)).toBe(false);
  });
});

describe('요청 주소 검사', () => {
  test('https 만(예외 꺼짐), IP 직접·이름 풀이 결과 중 하나라도 내부면 거부, 못 풀면 거부', async () => {
    G.setS3NetForTests({
      resolve: async (h) => {
        if (h === 'mixed.example.com') return [{ address: '52.216.1.1', family: 4 }, { address: '10.0.0.5', family: 4 }];
        if (h === 'v6local.example.com') return [{ address: 'fd00::5', family: 6 }];
        if (h === 'public.example.com') return [{ address: '52.216.1.1', family: 4 }];
        throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' });
      },
    });
    expect(await rejectReason(G.resolveS3Target('http://public.example.com/x'))).toBe('https required');
    expect(await rejectReason(G.resolveS3Target('https://169.254.169.254/latest/meta-data'))).toBe('blocked address 169.254.169.254');
    expect(await rejectReason(G.resolveS3Target('https://[::1]:9000/x'))).toBe('blocked address ::1');
    expect(await rejectReason(G.resolveS3Target('https://[::ffff:127.0.0.1]/x'))).toMatch(/^blocked address/);
    expect(await rejectReason(G.resolveS3Target('https://mixed.example.com/x'))).toBe('blocked address 10.0.0.5');
    expect(await rejectReason(G.resolveS3Target('https://v6local.example.com/x'))).toBe('blocked address fd00::5');
    expect(await rejectReason(G.resolveS3Target('https://missing.example.com/x'))).toBe('lookup failed (ENOTFOUND)');
    expect(await G.resolveS3Target('https://public.example.com/x')).toEqual({ address: '52.216.1.1', family: 4 });
  });

  test('s3Request 도 보내기 전에 막는다(연결 시도 없음)', async () => {
    let hits = 0;
    const port = await listen(createHttpServer((_q, r) => (hits++, r.end('x'))));
    expect(await rejectReason(G.s3Request(`https://127.0.0.1:${port}/b/k`, 'GET'))).toBe(`blocked address 127.0.0.1`);
    expect(await rejectReason(G.s3Request(`http://127.0.0.1:${port}/b/k`, 'GET'))).toBe('https required');
    expect(hits).toBe(0);
  });

  test('가상 호스트면 저장 검사에서 <bucket>.<host> 도 푼다', async () => {
    const seen: string[] = [];
    G.setS3NetForTests({ resolve: async (h) => (seen.push(h), h.startsWith('evil.') ? [{ address: '10.1.1.1', family: 4 }] : [{ address: '52.216.1.1', family: 4 }]) });
    await G.assertS3Endpoint('https://s3.ap-northeast-2.amazonaws.com', 'good');
    expect(seen).toEqual(['s3.ap-northeast-2.amazonaws.com', 'good.s3.ap-northeast-2.amazonaws.com']);
    expect(await rejectReason(G.assertS3Endpoint('https://s3.amazonaws.com', 'evil'))).toBe('blocked address 10.1.1.1');
  });

  test('DNS 리바인딩: 처음 풀이(공개)로 연결을 고정 — 연결 중 다시 풀지 않는다', async () => {
    // 이 시험에서만 127.0.0.1 을 "공개"로 본다. 두 번째 풀이는 내부 주소(10.255.255.1)를 돌려준다
    const answers = ['127.0.0.1', '10.255.255.1'];
    let calls = 0;
    G.setS3NetForTests({ resolve: async () => [{ address: answers[Math.min(calls++, 1)], family: 4 }], isBlocked: (ip) => ip !== '127.0.0.1' });
    let connections = 0;
    const port = await listen(createTcpServer((sock) => (connections++, sock.destroy())));
    // TLS 는 실패해도 된다 — 고정한 주소(127.0.0.1)로 연결이 왔는지, 이름 풀이가 한 번뿐인지 본다
    await G.s3Request(`https://rebind.example.com:${port}/b/k`, 'GET').catch(() => {});
    expect(connections).toBe(1);
    expect(calls).toBe(1);
    // 다음 요청은 다시 검사 → 이번 풀이는 내부 주소라 막힌다
    expect(await rejectReason(G.s3Request(`https://rebind.example.com:${port}/b/k`, 'GET'))).toBe('blocked address 10.255.255.1');
    expect(connections).toBe(1);
  });

  test('리다이렉트는 따라가지 않는다(3xx 그대로)', async () => {
    process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
    let targetHits = 0;
    const target = await listen(createHttpServer((_q, r) => (targetHits++, r.end('secret'))));
    const port = await listen(createHttpServer((_q, r) => (r.writeHead(307, { location: `http://127.0.0.1:${target}/internal` }), r.end())));
    const r = await G.s3Request(`http://127.0.0.1:${port}/b/k`, 'GET');
    expect(r.status).toBe(307);
    expect(targetHits).toBe(0);
  });

  test('이름 풀이가 5초 안에 끝나지 않으면 거부(요청이 매달리지 않게)', async () => {
    G.setS3NetForTests({ resolve: () => new Promise(() => {}) });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const p = rejectReason(G.resolveS3Target('https://slow.example.com/x'));
      await vi.advanceTimersByTimeAsync(G.S3_DNS_TIMEOUT_MS);
      expect(await p).toBe('lookup failed (ETIMEOUT)');
    } finally {
      vi.useRealTimers();
    }
    expect(G.S3_DNS_TIMEOUT_MS).toBe(5000);
  });

  test('예외 AXLAB_S3_ALLOW_PRIVATE=true(시험·개발 전용): 검사·이름 풀이 없이 http·내부 주소 허용', async () => {
    let calls = 0;
    G.setS3NetForTests({ resolve: async () => (calls++, []) });
    process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
    expect(await G.resolveS3Target('http://127.0.0.1:9000/x')).toBeNull();
    const port = await listen(createHttpServer((_q, r) => r.end('ok')));
    expect((await G.s3Request(`http://127.0.0.1:${port}/b/k`, 'GET')).status).toBe(200);
    expect(calls).toBe(0);
    // 정확히 'true' 만
    for (const v of ['yes', 'TRUE', 'True', ' true', 'true ', '1']) {
      process.env.AXLAB_S3_ALLOW_PRIVATE = v;
      expect(await rejectReason(G.resolveS3Target('http://127.0.0.1:9000/x'))).toBe('https required');
    }
  });
});

describe('연결 시험 오류는 한 문구', () => {
  const logText = async () => {
    await flushLog();
    const f = join(tmp.dir, 'logs', 'axlab.log');
    return existsSync(f) ? readFileSync(f, 'utf8') : '';
  };
  const GENERIC = { ok: false, code: 'unreachable', message: G.S3_UNREACHABLE };

  test('막힌 주소·닫힌 포트·S3 아닌 응답 → 같은 결과(포트·주소 단서 없음), 까닭은 로그에만', async () => {
    const blocked = await G.testS3(cfg('https://10.0.0.1:9000'), 'axlab');
    process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
    const closed = await G.testS3(cfg('http://127.0.0.1:1'), 'axlab');
    const webPort = await listen(createHttpServer((_q, r) => (r.writeHead(404, { 'content-type': 'text/html' }), r.end('<html>nginx</html>'))));
    const web = await G.testS3(cfg(`http://127.0.0.1:${webPort}`), 'axlab');
    expect(blocked).toEqual(GENERIC);
    expect(closed).toEqual(GENERIC);
    expect(web).toEqual(GENERIC);
    for (const r of [blocked, closed, web]) expect(JSON.stringify(r)).not.toMatch(/10\.0\.0\.1|127\.0\.0\.1|9000|ECONNREFUSED|404/);
    const logs = await logText();
    expect(logs).toContain('runpod s3 test failed');
    expect(logs).toContain('blocked address 10.0.0.1');
    expect(logs).not.toContain('guard-secret-0123456789');
    expect(logs).not.toContain('X-Amz-Signature');
  });

  test('PUT 이 된 뒤 GET 이 실패해도 시험 객체를 지운다(최선 — finally 의 DELETE)', async () => {
    process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
    const methods: string[] = [];
    const port = await listen(createHttpServer((q, r) => {
      methods.push(q.method ?? '');
      q.resume();
      if (q.method === 'GET') return void (r.writeHead(500), r.end('<Error><Code>InternalError</Code></Error>'));
      r.writeHead(q.method === 'DELETE' ? 204 : 200);
      r.end();
    }));
    expect(await G.testS3(cfg(`http://127.0.0.1:${port}`), 'axlab')).toEqual({ ok: false, step: 'get', code: 'InternalError' });
    expect(methods).toEqual(['PUT', 'GET', 'DELETE']);
    // DELETE 가 실패하면 한 번 더 시도
    methods.length = 0;
    let body2 = Buffer.alloc(0);
    const port2 = await listen(createHttpServer((q, r) => {
      methods.push(q.method ?? '');
      const chunks: Buffer[] = [];
      q.on('data', (c: Buffer) => chunks.push(c));
      q.on('end', () => {
        if (q.method === 'PUT') body2 = Buffer.concat(chunks);
        if (q.method === 'GET') return void r.end(body2);
        if (q.method === 'DELETE') return void (r.writeHead(500), r.end('<Error><Code>InternalError</Code></Error>'));
        r.end();
      });
    }));
    expect(await G.testS3(cfg(`http://127.0.0.1:${port2}`), 'axlab')).toEqual({ ok: false, step: 'delete', code: 'InternalError' });
    expect(methods).toEqual(['PUT', 'GET', 'DELETE', 'DELETE']);
    // 성공하면 DELETE 한 번뿐
    methods.length = 0;
    let body3 = Buffer.alloc(0);
    const port3 = await listen(createHttpServer((q, r) => {
      methods.push(q.method ?? '');
      const chunks: Buffer[] = [];
      q.on('data', (c: Buffer) => chunks.push(c));
      q.on('end', () => {
        if (q.method === 'PUT') body3 = Buffer.concat(chunks);
        if (q.method === 'GET') return void r.end(body3);
        r.writeHead(q.method === 'DELETE' ? 204 : 200);
        r.end();
      });
    }));
    expect(await G.testS3(cfg(`http://127.0.0.1:${port3}`), 'axlab')).toEqual({ ok: true });
    expect(methods).toEqual(['PUT', 'GET', 'DELETE']);
  });

  test('S3 가 오류 XML 로 답하면 단계·코드는 알려 준다(자격증명 고치기용)', async () => {
    process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
    const port = await listen(createHttpServer((_q, r) => (r.writeHead(403), r.end('<Error><Code>InvalidAccessKeyId</Code><Message>x</Message></Error>'))));
    expect(await G.testS3(cfg(`http://127.0.0.1:${port}`), 'axlab')).toEqual({ ok: false, step: 'put', code: 'InvalidAccessKeyId' });
  });
});

describe('저장할 때 검사', () => {
  const save = async (endpoint: string, extra: Record<string, unknown> = {}) => {
    try {
      await S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { endpoint, bucket: 'axlab-bucket', accessKeyId: 'GUARDACCESSKEY01', secretAccessKey: 'guard-secret-0123456789' }, ...extra });
      return 'ok';
    } catch (e) {
      if (e instanceof CourseError) return { status: e.status, message: e.message };
      throw e;
    }
  };

  test('내부 주소·http·못 푸는 주소 거부, 공개 https 저장, 주소가 그대로면 다시 풀지 않음', async () => {
    let calls = 0;
    G.setS3NetForTests({
      resolve: async (h) => {
        calls++;
        if (h === 'minio.lan') return [{ address: '192.168.0.10', family: 4 }];
        if (h === 'metadata.example.com') return [{ address: '169.254.169.254', family: 4 }];
        if (h === 's3.example.com') return [{ address: '52.216.1.1', family: 4 }];
        throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' });
      },
    });
    const NOT_PUBLIC = { status: 400, message: G.S3_ENDPOINT_NOT_PUBLIC };
    expect(await save('https://minio.lan:9000')).toEqual(NOT_PUBLIC);
    expect(await save('https://metadata.example.com')).toEqual(NOT_PUBLIC);
    expect(await save('https://127.0.0.1:9000')).toEqual(NOT_PUBLIC);
    expect(await save('http://s3.example.com')).toEqual(NOT_PUBLIC);
    expect(await save('https://nowhere.example.com')).toEqual(NOT_PUBLIC);
    expect(getDb().select().from(schema.courseRunpod).all()).toHaveLength(0);
    expect(await save('https://s3.example.com')).toBe('ok');
    const n = calls;
    await S.saveRunpodSettings(T1, 'c1', { idleMinutes: 20 });
    expect(calls).toBe(n);
  });

  test('예외 켜짐이면 사설 http 주소도 저장(시험·개발 전용)', async () => {
    getDb().delete(schema.courseRunpod).run();
    process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
    expect(await save('http://minio.lan:9000')).toBe('ok');
  });
});
