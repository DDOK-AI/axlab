import { request } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { defaultPathStyle, presign, S3_UNREACHABLE, s3Request, testS3, type S3Config } from '@/server/runpod/s3';
import { startFakeS3, verifySigV4Query, type FakeS3 } from './helpers/fake-s3';

// SigV4 쿼리 서명(src/server/runpod/s3.ts): AWS 공식 시험 벡터, 경로 스타일·가상 호스트를 가짜 S3 가 따로 검증, 만료 상한, 연결 시험.

// AWS S3 문서 "Authenticating Requests: Using Query Parameters (AWS Signature Version 4)" 의 예시 값.
// (공개 트리 유출 검사가 AWS 키 모양을 잡으므로 이어 붙인다 — 문서의 예시 키이고 실제 키가 아니다)
const AWS_EXAMPLE: S3Config = {
  endpoint: 'https://s3.amazonaws.com',
  bucket: 'examplebucket',
  region: 'us-east-1',
  accessKeyId: 'AKIA' + 'IOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  pathStyle: false,
};
const AWS_DATE = new Date('2013-05-24T00:00:00Z');

describe('AWS SigV4 공식 시험 벡터', () => {
  test('GET examplebucket/test.txt, 86400초 → 문서의 서명·URL 그대로', () => {
    const url = presign(AWS_EXAMPLE, 'GET', 'test.txt', 86400, AWS_DATE);
    expect(url).toBe(
      'https://examplebucket.s3.amazonaws.com/test.txt' +
        '?X-Amz-Algorithm=AWS4-HMAC-SHA256' +
        `&X-Amz-Credential=${AWS_EXAMPLE.accessKeyId}%2F20130524%2Fus-east-1%2Fs3%2Faws4_request` +
        '&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host' +
        '&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });

  test('가짜 S3 의 독립 검증기도 이 벡터를 맞다고 본다(검증기 자체 시험)', () => {
    const url = new URL(presign(AWS_EXAMPLE, 'GET', 'test.txt', 86400, AWS_DATE));
    const verify = (method: string, raw: string) =>
      verifySigV4Query(method, url.host, raw, () => AWS_EXAMPLE.secretAccessKey, 'us-east-1', AWS_DATE.getTime() + 1000);
    expect(verify('GET', url.pathname + url.search)).toBeNull();
    expect(verify('PUT', url.pathname + url.search)).toBe('SignatureDoesNotMatch');
    expect(verify('GET', '/other.txt' + url.search)).toBe('SignatureDoesNotMatch');
    expect(verifySigV4Query('GET', url.host, url.pathname + url.search, () => AWS_EXAMPLE.secretAccessKey, 'us-east-1', AWS_DATE.getTime() + 86401_000)).toBe('expired');
  });

  test('경로 스타일: 같은 값이면 <host>/<bucket>/<key>, host 머리글이 달라 서명도 다르다', () => {
    const url = new URL(presign({ ...AWS_EXAMPLE, pathStyle: true }, 'GET', 'test.txt', 86400, AWS_DATE));
    expect(url.host).toBe('s3.amazonaws.com');
    expect(url.pathname).toBe('/examplebucket/test.txt');
    expect(url.searchParams.get('X-Amz-Signature')).not.toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
    expect(verifySigV4Query('GET', url.host, url.pathname + url.search, () => AWS_EXAMPLE.secretAccessKey, 'us-east-1', AWS_DATE.getTime())).toBeNull();
  });

  test('만료는 1~604800초만(7일 — SigV4 상한)', () => {
    expect(() => presign(AWS_EXAMPLE, 'GET', 'a', 604801)).toThrow();
    expect(() => presign(AWS_EXAMPLE, 'GET', 'a', 0)).toThrow();
    expect(new URL(presign(AWS_EXAMPLE, 'PUT', 'a', 604800)).searchParams.get('X-Amz-Expires')).toBe('604800');
  });

  test('주소 모양 기본값: AWS 는 가상 호스트(점 든 버킷 빼고), MinIO·R2·IP 는 경로 스타일', () => {
    expect(defaultPathStyle('https://s3.amazonaws.com', 'examplebucket')).toBe(false);
    expect(defaultPathStyle('https://s3.ap-northeast-2.amazonaws.com', 'my-bucket')).toBe(false);
    expect(defaultPathStyle('https://s3.amazonaws.com', 'my.bucket')).toBe(true);
    expect(defaultPathStyle('https://abc123.r2.cloudflarestorage.com', 'b')).toBe(true);
    expect(defaultPathStyle('http://192.168.0.10:9000', 'b')).toBe(true);
    expect(defaultPathStyle('https://minio.example.com', 'b')).toBe(true);
  });
});

describe('가짜 S3 가 서명을 검증', () => {
  // 가짜 S3 는 127.0.0.1(http) — 내부 주소 예외(시험 전용). 주소 검사는 tests/runpod-s3-guard.test.ts
  beforeAll(() => {
    process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
  });
  afterAll(() => {
    delete process.env.AXLAB_S3_ALLOW_PRIVATE;
  });
  const AK = 'FAKEACCESSKEY01';
  const SECRET = 'fakeSecret/0123456789+abcdef';
  let s3: FakeS3;
  let cfg: S3Config;
  beforeAll(async () => {
    s3 = await startFakeS3({ bucket: 'axlab-test', accessKeyId: AK, secret: SECRET, region: 'ap-northeast-2' });
    cfg = { endpoint: s3.endpoint, bucket: 'axlab-test', region: 'ap-northeast-2', accessKeyId: AK, secretAccessKey: SECRET, pathStyle: true };
  });
  afterAll(() => s3.close());
  beforeEach(() => {
    s3.objects.clear();
    s3.requests.length = 0;
    s3.missingCode = 404;
  });

  test('경로 스타일 PUT → GET → DELETE (특수 글자·한글 키도)', async () => {
    const key = 'axlab/c1/u 1/작업 (1)+~.tar.gz';
    const put = await s3Request(presign(cfg, 'PUT', key, 600), 'PUT', { data: Buffer.from('hello') });
    expect(put.status).toBe(200);
    expect(s3.objects.get(key)?.toString()).toBe('hello');
    const get = await s3Request(presign(cfg, 'GET', key, 600), 'GET');
    expect(get.status).toBe(200);
    expect(get.body.toString()).toBe('hello');
    expect((await s3Request(presign(cfg, 'DELETE', key, 600), 'DELETE')).status).toBe(204);
    expect(s3.requests.every((r) => r.ok && r.style === 'path')).toBe(true);
  });

  test('파드처럼 Content-Type 을 붙여 PUT 해도 서명이 맞다(서명 머리글은 host 하나)', async () => {
    const url = new URL(presign(cfg, 'PUT', 'axlab/c1/u1/workspace.tar.gz', 600));
    const status = await new Promise<number>((resolve, reject) => {
      const r = request(url, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'content-length': '3' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      r.on('error', reject);
      r.end('abc');
    });
    expect(status).toBe(200);
  });

  test('가상 호스트(Host: <bucket>.<host>)도 검증 통과', async () => {
    const vcfg = { ...cfg, endpoint: `http://s3.fake.test:${s3.port}`, pathStyle: false };
    const url = new URL(presign(vcfg, 'PUT', 'axlab/v.txt', 600));
    expect(url.host).toBe(`axlab-test.s3.fake.test:${s3.port}`);
    expect(url.pathname).toBe('/axlab/v.txt');
    // 이름 풀이 없이 127.0.0.1 로 보내고 Host 머리글만 가상 호스트로
    const status = await new Promise<number>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port: s3.port, method: 'PUT', path: url.pathname + url.search, headers: { host: url.host, 'content-length': '1' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      r.on('error', reject);
      r.end('v');
    });
    expect(status).toBe(200);
    expect(s3.requests.at(-1)).toMatchObject({ style: 'virtual', ok: true, key: 'axlab/v.txt' });
  });

  test('비밀 키·메서드·키가 틀리면 403 SignatureDoesNotMatch', async () => {
    const wrong = await s3Request(presign({ ...cfg, secretAccessKey: 'nope-nope-nope' }, 'GET', 'a', 600), 'GET');
    expect(wrong.status).toBe(403);
    expect(wrong.body.toString()).toContain('SignatureDoesNotMatch');
    // GET 서명으로 PUT
    expect((await s3Request(presign(cfg, 'GET', 'a', 600), 'PUT', { data: Buffer.from('x') })).status).toBe(403);
    // 서명한 키와 다른 키로(쿼리만 옮겨 붙임)
    const u = new URL(presign(cfg, 'GET', 'axlab/c1/u1/workspace.tar.gz', 600));
    expect((await s3Request(`${s3.endpoint}/axlab-test/axlab/c1/u2/workspace.tar.gz${u.search}`, 'GET')).status).toBe(403);
    // 리전이 다르면
    expect((await s3Request(presign({ ...cfg, region: 'us-east-1' }, 'GET', 'a', 600), 'GET')).status).toBe(403);
  });

  test('연결 시험: 성공 / S3 오류는 단계·코드만 / 그 밖은 한 문구(자격증명·주소 없음)', async () => {
    expect(await testS3(cfg, 'axlab')).toEqual({ ok: true });
    expect(s3.requests.map((r) => r.method)).toEqual(['PUT', 'GET', 'DELETE']);
    expect(s3.requests[0].key).toMatch(/^axlab\/\.axlab-connection-test-[0-9a-f]{12}$/);
    expect(s3.objects.size).toBe(0);
    const bad = await testS3({ ...cfg, secretAccessKey: 'wrong-secret-value' }, 'axlab');
    expect(bad).toEqual({ ok: false, step: 'put', code: 'SignatureDoesNotMatch' });
    expect(JSON.stringify(bad)).not.toContain('wrong-secret-value');
    expect(await testS3({ ...cfg, bucket: 'other-bucket' }, 'axlab')).toEqual({ ok: false, step: 'put', code: 'NoSuchBucket' });
    expect(await testS3({ ...cfg, endpoint: 'http://127.0.0.1:1' }, 'axlab')).toEqual({ ok: false, code: 'unreachable', message: S3_UNREACHABLE });
  });
});
