// 실습 출처 방식(환경 변수) — 공개 하위 도메인(AXLAB_LAB_DOMAIN) 또는 LAN 포트 범위(AXLAB_LAB_PORT_RANGE). 실습 프록시(./lab-proxy.ts)와 시작 검사가 쓴다.

export type LabMode =
  | { kind: 'public'; domain: string; scheme: 'https:' | 'http:'; portSuffix: string }
  | { kind: 'lan'; from: number; to: number };

const HOST_RE = /^[a-z0-9.\-:[\]]+$/i;
const DOMAIN_RE = /^(?=.{1,200}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function publicUrl(env: NodeJS.ProcessEnv): URL | null {
  const raw = env.AXLAB_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/** 환경 변수 → 실습 출처 방식. 잘못된 설정이면 { error }(서버가 시작하지 않는다). */
export function labModeFromEnv(env: NodeJS.ProcessEnv = process.env, mainPort = Number(env.PORT) || 3000): { mode: LabMode } | { error: string } {
  const domain = env.AXLAB_LAB_DOMAIN?.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  if (domain) {
    if (!DOMAIN_RE.test(domain)) return { error: `AXLAB_LAB_DOMAIN(${domain}) 이 올바른 도메인이 아니에요(예: lab.example.com)` };
    const pub = publicUrl(env);
    const host = pub?.hostname.toLowerCase();
    if (host && (host === domain || host.endsWith('.' + domain)))
      return { error: `LMS 주소(${host})가 AXLAB_LAB_DOMAIN(${domain}) 아래에 있어요 — 실습 전용 도메인을 따로 두세요(예: lab.example.com)` };
    return { mode: { kind: 'public', domain, scheme: pub?.protocol === 'http:' ? 'http:' : 'https:', portSuffix: pub?.port ? ':' + pub.port : '' } };
  }
  const raw = env.AXLAB_LAB_PORT_RANGE?.trim();
  let from = mainPort + 100;
  let to = mainPort + 999;
  if (raw) {
    const m = /^(\d{1,5})\s*-\s*(\d{1,5})$/.exec(raw);
    if (!m) return { error: `AXLAB_LAB_PORT_RANGE(${raw}) 형식이 틀렸어요 — 예: 3100-3999` };
    from = Number(m[1]);
    to = Number(m[2]);
  }
  if (from < 1 || to > 65535 || from > to) return { error: `실습 포트 범위(${from}-${to})가 올바르지 않아요 — 1~65535 안에서 작은 수-큰 수로(AXLAB_LAB_PORT_RANGE)` };
  if (mainPort >= from && mainPort <= to) return { error: `실습 포트 범위(${from}-${to})에 서버 포트(${mainPort})가 들어 있어요(AXLAB_LAB_PORT_RANGE)` };
  return { mode: { kind: 'lan', from, to } };
}

/** Host 머리글 → {hostname, port}. 형식 밖이면 null */
export function splitHost(host: string | undefined): { hostname: string; port: string } | null {
  if (!host || !HOST_RE.test(host)) return null;
  const h = host.toLowerCase();
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(h);
  return m ? { hostname: m[1], port: m[2] ?? '' } : null;
}
