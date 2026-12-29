// readJson 본문 상한 — 인증 없이 닿는 경로에 큰 본문을 보내 메모리를 소진시키는 문제(2026-11-08 보안 점검)의 회귀 방지.
import { expect, test } from 'vitest';
import { BodyTooLargeError, capRequestBody, JSON_BODY_MAX, JSON_BODY_MAX_PUBLIC, readJson } from '@/server/http';

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, duplex: 'half' } as RequestInit);

test('작은 JSON 은 읽고, 객체가 아니거나 깨진 것은 null', async () => {
  expect(await readJson(post('{"a":1}'))).toEqual({ a: 1 });
  expect(await readJson(post('[1]'))).toBeNull();
  expect(await readJson(post('nope'))).toBeNull();
  expect(await readJson(post(''))).toBeNull();
});

test('선언된 Content-Length 가 상한을 넘으면 본문을 읽지 않는다', async () => {
  const big = JSON.stringify({ pad: 'x'.repeat(JSON_BODY_MAX_PUBLIC + 10) });
  expect(await readJson(post(big), JSON_BODY_MAX_PUBLIC)).toBeNull();
  // 같은 본문이 일반 상한(1MB)에서는 통과
  expect(await readJson(post(big))).toMatchObject({ pad: expect.any(String) });
  // 잘못된 Content-Length
  expect(await readJson(post('{"a":1}', { 'content-length': '12abc' }))).toBeNull();
});

test('Content-Length 없이(chunked) 또는 거짓말해도 읽은 만큼 세어 상한에서 멈춘다', async () => {
  const chunk = new TextEncoder().encode('x'.repeat(4096));
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent > JSON_BODY_MAX_PUBLIC * 4) return c.close();
      sent += chunk.length;
      c.enqueue(chunk);
    },
  });
  expect(await readJson(post(stream), JSON_BODY_MAX_PUBLIC)).toBeNull();
  expect(sent).toBeLessThan(JSON_BODY_MAX_PUBLIC * 2); // 끝까지 다 읽지 않고 중간에 멈췄다
  // 길이를 작게 속여도 실제 바이트로 막는다
  const big = JSON.stringify({ pad: 'x'.repeat(JSON_BODY_MAX_PUBLIC + 10) });
  expect(await readJson(post(big, { 'content-length': '10' }), JSON_BODY_MAX_PUBLIC)).toBeNull();
});

test('일반 상한은 1MB', () => {
  expect(JSON_BODY_MAX).toBe(1024 * 1024);
  expect(JSON_BODY_MAX_PUBLIC).toBe(16 * 1024);
});

test('capRequestBody: 선언 길이가 숫자가 아니거나 크면 읽기 전에 413', async () => {
  for (const bad of ['abc', '-1', '1e3', String(JSON_BODY_MAX_PUBLIC + 1)]) {
    const r = capRequestBody(post('{"a":1}', { 'content-length': bad }), JSON_BODY_MAX_PUBLIC);
    expect(r).toBeInstanceOf(Response);
    expect((r as Response).status).toBe(413);
  }
  const ok = capRequestBody(post('{"a":1}'), JSON_BODY_MAX_PUBLIC);
  expect(ok).toBeInstanceOf(Request);
  expect(await (ok as Request).json()).toEqual({ a: 1 });
});

test('capRequestBody: Content-Length 없는 chunked 도 읽은 만큼 세어 끊는다(외부 핸들러가 본문을 읽다가 오류) — 메모리가 상한 근처에서 멈춘다', async () => {
  const chunk = new TextEncoder().encode('x'.repeat(4096));
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent > JSON_BODY_MAX_PUBLIC * 50) return c.close();
      sent += chunk.length;
      c.enqueue(chunk);
    },
  });
  const capped = capRequestBody(post(stream), JSON_BODY_MAX_PUBLIC) as Request;
  await expect(capped.text()).rejects.toBeInstanceOf(BodyTooLargeError);
  expect(sent).toBeLessThan(JSON_BODY_MAX_PUBLIC * 3);
  // 길이를 작게 속여도 실제 바이트로 막는다
  const big = JSON.stringify({ pad: 'x'.repeat(JSON_BODY_MAX_PUBLIC + 10) });
  const lied = capRequestBody(post(big, { 'content-length': '10' }), JSON_BODY_MAX_PUBLIC);
  if (lied instanceof Request) await expect(lied.text()).rejects.toBeInstanceOf(BodyTooLargeError);
});

test('capRequestBody: 본문이 없는 요청은 그대로', () => {
  const g = new Request('http://localhost/x');
  expect(capRequestBody(g, 10)).toBe(g);
});
