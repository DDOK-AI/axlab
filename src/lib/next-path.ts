// 로그인 뒤 돌아갈 곳(?next=): 같은 출처의 상대 경로만 — 다른 사이트로 보내는 열린 리다이렉트를 막는다.
// '/' 로 시작하고 '//'·'/\'(브라우저가 다른 호스트로 읽는다)·역슬래시·제어문자·인코딩된 슬래시(%2f·%5c)가 없어야 한다.
// 점 세그먼트(`/.//x`, `/a/..//x`, `/%2e//x`)는 정규화하면 `//x` 가 되므로, 같은 검사를 정규화한 결과에도 다시 한다. 아니면 null.
const BASE = 'http://axlab.invalid';

const unsafe = (p: string) => p[0] !== '/' || p[1] === '/' || /[\\\u0000-\u001f\u007f]/.test(p) || /%(2f|5c)/i.test(p);

export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512 || unsafe(raw)) return null;
  try {
    const u = new URL(raw, BASE);
    if (u.origin !== BASE) return null;
    const out = u.pathname + u.search + u.hash;
    return unsafe(out) ? null : out;
  } catch {
    return null;
  }
}
