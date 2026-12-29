import { afterAll, afterEach, describe, expect, test } from 'vitest';
import { withTempDb } from './helpers/db';

// 과정 비밀값 암호화(spec "공통: 비밀값 저장"): 왕복·AAD 변조 탐지·비밀값 교체 시 null(던지지 않음).
const tmp = withTempDb();
afterAll(() => tmp.cleanup());
const origSecret = process.env.AXLAB_SECRET;
afterEach(() => {
  if (origSecret === undefined) delete process.env.AXLAB_SECRET;
  else process.env.AXLAB_SECRET = origSecret;
});

const { seal, open } = await import('@/server/secrets');

describe('seal/open', () => {
  test('왕복 — 한글·줄바꿈·빈 값', () => {
    for (const v of ['sk-or-v1-abcdef', '여러 줄\n값 "따옴표" $HOME', '']) {
      const s = seal('c1', 'env', 'API_KEY', v);
      expect(s).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
      expect(s).not.toContain(v || '\u0000');
      expect(open('c1', 'env', 'API_KEY', s)).toBe(v);
    }
  });

  test('같은 값도 매번 다른 암호문(무작위 nonce)', () => {
    expect(seal('c1', 'env', 'A', 'x')).not.toBe(seal('c1', 'env', 'A', 'x'));
  });

  test('AAD(과정·종류·이름)가 다르면 null — 다른 칸으로 옮겨 붙이지 못한다', () => {
    const s = seal('c1', 'env', 'A', 'value');
    expect(open('c2', 'env', 'A', s)).toBeNull();
    expect(open('c1', 'learner', 'A', s)).toBeNull();
    expect(open('c1', 'env', 'B', s)).toBeNull();
  });

  test('암호문·태그를 바꾸면 null', () => {
    const s = seal('c1', 'env', 'A', 'value');
    const [v, n, b] = s.split(':');
    const buf = Buffer.from(b, 'base64');
    buf[0] ^= 1;
    expect(open('c1', 'env', 'A', `${v}:${n}:${buf.toString('base64')}`)).toBeNull();
    const tag = Buffer.from(b, 'base64');
    tag[tag.length - 1] ^= 1;
    expect(open('c1', 'env', 'A', `${v}:${n}:${tag.toString('base64')}`)).toBeNull();
  });

  test('형식이 틀리면 null(던지지 않음)', () => {
    for (const bad of ['', 'v2:a:b', 'v1::', 'v1:AAAA:AAAA', 'plain', 'v1:%%%:%%%']) expect(open('c1', 'env', 'A', bad)).toBeNull();
    // 정확히 세 조각 — 뒤에 붙은 조각이 있으면 거부
    const good = seal('c1', 'env', 'A', 'value');
    expect(open('c1', 'env', 'A', good + ':junk')).toBeNull();
    expect(open('c1', 'env', 'A', good + ':')).toBeNull();
  });

  test('서버 비밀값(AXLAB_SECRET)이 바뀌면 null', () => {
    process.env.AXLAB_SECRET = 'first-secret-value';
    const s = seal('c1', 'env', 'A', 'value');
    expect(open('c1', 'env', 'A', s)).toBe('value');
    process.env.AXLAB_SECRET = 'second-secret-value';
    expect(open('c1', 'env', 'A', s)).toBeNull();
    process.env.AXLAB_SECRET = 'first-secret-value';
    expect(open('c1', 'env', 'A', s)).toBe('value');
  });
});
