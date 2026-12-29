import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accessLogPath, flushLog, log, redact, redactId, withRequest } from '@/server/log';
import { withTempDb } from './helpers/db';

const R = '[가림]';
const HEX = 'a'.repeat(32) + '0123456789abcdef'.repeat(2);

describe('redact', () => {
  it('키 이름(대소문자 무시)으로 가린다', () => {
    const out = redact({ Password: 'x', client_secret: 'x', accessToken: 'x', Authorization: 'x', Cookie: 'x', apiKey: 'x', key: 'x', code: 'x', name: 'ok' });
    expect(out).toEqual({ Password: R, client_secret: R, accessToken: R, Authorization: R, Cookie: R, apiKey: R, key: R, code: R, name: 'ok' });
  });
  it('낱말 규칙: 비밀 이름은 가리고 비슷해 보이는 평범한 이름은 남긴다', () => {
    const secrets = ['apiKey', 'apikey', 'x-api-key', 'api_key', 'privateKey', 'setupCode', 'code', 'accessToken', 'token', 'sessionToken', 'sessionId', 'passwd', 'jwt', 'otp', 'pin', 'credentials', 'Set-Cookie'];
    const plain = ['statusCode', 'errorCode', 'exitCode', 'itemKey', 'keyCount', 'sortKey', 'messageKey', 'ruleType', 'keyboard', 'tokenCount', 'tokenLimit', 'token_usage', 'tokens', 'encoder', 'barcode', 'session', 'name'];
    const out = redact(Object.fromEntries([...secrets, ...plain].map((k) => [k, 'v']))) as Record<string, string>;
    for (const k of secrets) expect(out[k], k).toBe(R);
    for (const k of plain) expect(out[k], k).toBe('v');
  });
  it('env 아래 값은 모두 가리고 이름은 남긴다', () => {
    expect(redact({ ENV: { FOO: 'bar', N: 1 }, other: { env: 'x' } })).toEqual({ ENV: { FOO: R, N: R }, other: { env: R } });
  });
  it('자유 문장 속 password=… 조각과 설정 코드 글자표', () => {
    const s = (v: string) => (redact({ msg: v }) as { msg: string }).msg;
    expect(s('login password=hunter2 token=abc, ok')).toBe(`login password=${R} token=${R}, ok`);
    expect(s('주문 ABCD-1234 와 OI01-IL00 그리고 2026-1101')).toBe('주문 ABCD-1234 와 OI01-IL00 그리고 2026-1101');
    expect(s('코드 ABCD-2345')).toBe(`코드 ${R}`);
  });
  it('UUID 안의 숫자 4-4 조각은 설정 코드로 보지 않는다(기록이 망가지지 않게), 따로 선 ABCD-2345 는 가린다', () => {
    const s = (v: string) => (redact({ msg: v }) as { msg: string }).msg;
    const uuid = '123e4567-6765-4724-a456-426614174000';
    expect(s(uuid)).toBe(uuid);
    expect(s(`퀴즈 ${uuid} 공개`)).toBe(`퀴즈 ${uuid} 공개`);
    expect(s('ABCD-2345')).toBe(R);
    expect(s('(ABCD-2345)')).toBe(`(${R})`);
    expect(s('X-ABCD-2345')).toBe('X-ABCD-2345');
  });
  it('redactId: 식별자는 짧은 모양(설정 코드)을 건너뛰고 분명한 토큰 모양만 가린다', () => {
    expect(redactId('ABCD-2345')).toBe('ABCD-2345');
    expect(redactId('123e4567-6765-4724-a456-426614174000')).toBe('123e4567-6765-4724-a456-426614174000');
    expect(redactId('sk-or-v1-abcdef123456')).toBe(R);
  });
  it('값 모양으로 가린다', () => {
    const s = (v: string) => redact({ msg: v }) as { msg: string };
    expect(s('k sk-abcdefghij1234567890 z').msg).toBe(`k ${R} z`);
    expect(s('sk-or-v1-abcdef1234567890').msg).toBe(R);
    expect(s('glpat-abcDEF123456_xyz').msg).toBe(R);
    expect(s('rpa_ABCDEF0123456789ABCDEF').msg).toBe(R);
    expect(s('Authorization: Bearer abc.def-123').msg).toBe(`Authorization: ${R}`);
    expect(s('코드 ABCD-2345 입니다').msg).toBe(`코드 ${R} 입니다`);
    expect(s(`tok ${HEX}`).msg).toBe(`tok ${R}`);
    expect(s('평범한 문장').msg).toBe('평범한 문장');
  });
  it('중첩 객체·배열·Error', () => {
    const out = redact({ a: [{ token: 't' }, 'sk-abcdefghij1234'], b: { c: { password: 'p', d: 1 } }, e: new Error('boom sk-abcdefghij1234') }) as { a: unknown; b: { c: unknown }; e: { message: string } };
    expect(out.a).toEqual([{ token: R }, R]);
    expect(out.b.c).toEqual({ password: R, d: 1 });
    expect(out.e.message).toBe(`boom ${R}`);
  });
  it('순환 참조에 안전하고 원본을 바꾸지 않는다', () => {
    const o: Record<string, unknown> = { n: 1, secret: 's' };
    o.self = o;
    const out = redact(o) as Record<string, unknown>;
    expect(out.self).toBe('[순환]');
    expect(out.secret).toBe(R);
    expect(o.secret).toBe('s');
    const shared = { x: 1 };
    expect(redact({ a: shared, b: shared })).toEqual({ a: { x: 1 }, b: { x: 1 } });
  });
});

describe('log 파일 싱크', () => {
  let t: ReturnType<typeof withTempDb>;
  const file = () => join(t.dir, 'logs', 'axlab.log');
  // 파일 쓰기는 비동기 스트림 — 읽기 전에 flushLog
  const lines = async () => (await flushLog(), readFileSync(file(), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  beforeEach(() => {
    t = withTempDb();
  });
  afterEach(() => {
    delete process.env.AXLAB_LOG_LEVEL;
    delete process.env.AXLAB_LOG_MAX_BYTES;
    delete process.env.AXLAB_LOG_FILES;
    t.cleanup();
  });

  it('쓴 줄에 비밀값이 없다', async () => {
    log.info('로그인 sk-or-v1-abcdef1234567890', { password: 'hunter2', nested: { Authorization: 'Bearer abc123' }, note: `t ${HEX}`, setup: 'ABCD-2345' });
    log.error('실패', { err: new Error('키 sk-abcdefghij1234567890 노출') });
    await flushLog();
    const raw = readFileSync(file(), 'utf8');
    for (const secret of ['hunter2', 'abc123', HEX, 'ABCD-2345', 'sk-or-v1', 'sk-abcdefghij']) expect(raw).not.toContain(secret);
    const [a, b] = await lines();
    expect(a).toMatchObject({ level: 'info', msg: `로그인 ${R}` });
    expect(a.fields.password).toBe(R);
    expect(b.level).toBe('error');
  });

  it('withRequest 는 reqId 를 모든 줄에 붙인다', async () => {
    withRequest('req-1', { ip: '1.2.3.4' }).warn('느려요', { ms: 5 });
    expect((await lines())[0]).toMatchObject({ level: 'warn', fields: { reqId: 'req-1', ip: '1.2.3.4', ms: 5 } });
  });

  it('수준 필터: 기본 info, AXLAB_LOG_LEVEL 로 바꾼다', async () => {
    log.debug('d1');
    log.info('i1');
    expect((await lines()).map((l) => l.msg)).toEqual(['i1']);
    process.env.AXLAB_LOG_LEVEL = 'debug';
    log.debug('d2');
    process.env.AXLAB_LOG_LEVEL = 'error';
    log.warn('w3');
    log.error('e3');
    expect((await lines()).map((l) => l.msg)).toEqual(['i1', 'd2', 'e3']);
  });

  it('상한을 넘으면 회전하고 개수를 지킨다', async () => {
    process.env.AXLAB_LOG_MAX_BYTES = '300';
    process.env.AXLAB_LOG_FILES = '2';
    for (let i = 0; i < 20; i++) log.info(`줄 ${i}`, { pad: 'x'.repeat(60) });
    await flushLog();
    const names = readdirSync(join(t.dir, 'logs')).sort();
    expect(names).toEqual(['axlab.log', 'axlab.log.1', 'axlab.log.2']);
    expect(existsSync(join(t.dir, 'logs', 'axlab.log.3'))).toBe(false);
    expect((await lines()).at(-1)!.msg).toBe('줄 19');
    expect(readFileSync(file(), 'utf8').length).toBeLessThan(600);
    // 줄은 잃지 않는다: 남은 파일들의 줄 = 마지막 줄들(순서대로, 빠짐 없이)
    const all = ['axlab.log.2', 'axlab.log.1', 'axlab.log'].flatMap((n) => readFileSync(join(t.dir, 'logs', n), 'utf8').trim().split('\n').map((l) => JSON.parse(l).msg as string));
    const firstN = Number(all[0].split(' ')[1]);
    expect(all).toEqual(Array.from({ length: 20 - firstN }, (_, i) => `줄 ${firstN + i}`));
  });

  it('쓰기는 비동기 스트림 — 줄을 남긴 직후 파일이 비어 있어도 flushLog 뒤엔 순서대로 다 있다', async () => {
    for (let i = 0; i < 200; i++) log.info(`a${i}`);
    await flushLog();
    expect((await lines()).map((l) => l.msg)).toEqual(Array.from({ length: 200 }, (_, i) => `a${i}`));
  });
});

describe('accessLogPath', () => {
  it('쿼리를 버리고 RunPod 자료 받기 토큰(경로)을 가린다', () => {
    expect(accessLogPath('/api/runpod/fetch/abc.DEF-123_xyz?x=1')).toBe(`/api/runpod/fetch/${R}`);
    expect(accessLogPath('/api/runpod/fetch/tok/extra')).toBe(`/api/runpod/fetch/${R}/extra`);
    expect(accessLogPath('/api/courses/c1/runpod/pods?token=s')).toBe('/api/courses/c1/runpod/pods');
    expect(accessLogPath('/x/api/runpod/fetch/keep')).toBe('/x/api/runpod/fetch/keep');
  });
});
