// 과정 비밀값 암호화(spec "공통: 비밀값 저장") — 환경 변수 값·OpenRouter 관리 키·학습자 키·RunPod 관리 키·S3 비밀 키·파드 비밀을 디스크에 암호문으로 둔다.
// 키: AXLAB_SECRET(또는 데이터 폴더의 생성 비밀값 — auth.ts resolveSecret, 세션과 같은 출처)에서 HKDF-SHA256(info axlab:course-secrets:v1) 32바이트.
// AES-256-GCM, 값마다 무작위 12바이트 nonce, AAD = `<courseId>:<kind>:<name>` — 암호문을 다른 과정·칸으로 옮겨 붙이면 풀리지 않는다.
// 저장 형식 `v1:<b64 nonce>:<b64 ciphertext+tag>`. 풀기 실패(비밀값이 바뀜·변조·형식 틀림)는 null — 던지지 않는다(화면은 "다시 저장해 주세요").
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { resolveSecret } from './auth';

export type SecretKind = 'env' | 'openrouter' | 'learner' | 'runpod';

const INFO = 'axlab:course-secrets:v1';
const TAG_BYTES = 16;

// 비밀값이 바뀌면(테스트·운영 교체) 다시 뽑는다
let cache: { secret: string; key: Buffer } | null = null;
function key(): Buffer {
  const secret = resolveSecret();
  if (cache?.secret !== secret) cache = { secret, key: Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), INFO, 32)) };
  return cache.key;
}

const aad = (courseId: string, kind: SecretKind, name: string) => Buffer.from(`${courseId}:${kind}:${name}`, 'utf8');

export function seal(courseId: string, kind: SecretKind, name: string, plain: string): string {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), nonce);
  c.setAAD(aad(courseId, kind, name));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final(), c.getAuthTag()]);
  return `v1:${nonce.toString('base64')}:${body.toString('base64')}`;
}

export function open(courseId: string, kind: SecretKind, name: string, sealed: string): string | null {
  try {
    const parts = sealed.split(':');
    if (parts.length !== 3) return null;
    const [v, n, b] = parts;
    if (v !== 'v1' || !n || !b) return null;
    const nonce = Buffer.from(n, 'base64');
    const body = Buffer.from(b, 'base64');
    if (nonce.length !== 12 || body.length < TAG_BYTES) return null;
    const d = createDecipheriv('aes-256-gcm', key(), nonce);
    d.setAAD(aad(courseId, kind, name));
    d.setAuthTag(body.subarray(body.length - TAG_BYTES));
    return Buffer.concat([d.update(body.subarray(0, body.length - TAG_BYTES)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}
