import { createHash, createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// 가짜 S3 호환 저장소: SigV4 쿼리 서명을 서버 쪽에서 따로 다시 계산해 검증한다(src/server/runpod/s3.ts 를 쓰지 않는다).
// 경로 스타일(/<bucket>/<key>)과 가상 호스트(Host: <bucket>.<host>)를 모두 받는다. 객체는 메모리. Content-Length 없는 PUT 은 411.
// missingCode: 없는 키에 줄 상태(기본 404 NoSuchKey — R2·일부 저장소처럼 403 흉내도 가능).

export interface FakeS3Request {
  method: string;
  bucket: string;
  key: string;
  style: 'path' | 'virtual';
  ok: boolean;
  headers: IncomingMessage['headers'];
}

export interface FakeS3 {
  endpoint: string;
  port: number;
  objects: Map<string, Buffer>;
  requests: FakeS3Request[];
  missingCode: 404 | 403;
  /** 다음 PUT 들을 500 으로 */
  failPuts: boolean;
  /** true 면 PUT 응답을 releasePuts() 까지 붙잡는다(올리는 중 흉내) */
  holdPuts: boolean;
  releasePuts(): void;
  close(): Promise<void>;
}

const xml = (code: string) => `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>fake</Message></Error>`;

// RFC 3986 비예약 글자 밖은 %XX(encodeURIComponent 가 남기는 !'()* 도 인코딩)
function enc(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** 받은 요청(메서드·Host·원래 경로+쿼리)이 이 비밀 키로 맞게 서명됐는가. 시각: now(ms) */
export function verifySigV4Query(method: string, host: string, rawUrl: string, secretFor: (akid: string) => string | undefined, region: string, now = Date.now()): string | null {
  const qi = rawUrl.indexOf('?');
  if (qi < 0) return 'no query';
  const rawPath = rawUrl.slice(0, qi);
  const params = new URLSearchParams(rawUrl.slice(qi + 1));
  const sig = params.get('X-Amz-Signature');
  const algo = params.get('X-Amz-Algorithm');
  const cred = params.get('X-Amz-Credential');
  const date = params.get('X-Amz-Date');
  const expires = Number(params.get('X-Amz-Expires'));
  const signed = params.get('X-Amz-SignedHeaders');
  if (!sig || algo !== 'AWS4-HMAC-SHA256' || !cred || !date || !signed) return 'missing params';
  if (signed !== 'host') return 'signed headers';
  if (!Number.isInteger(expires) || expires < 1 || expires > 604800) return 'expires';
  const [akid, day, reg, svc, term] = cred.split('/');
  if (reg !== region || svc !== 's3' || term !== 'aws4_request' || date.slice(0, 8) !== day) return 'scope';
  const secret = secretFor(akid);
  if (!secret) return 'InvalidAccessKeyId';
  const t = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +date.slice(9, 11), +date.slice(11, 13), +date.slice(13, 15));
  if (now > t + expires * 1000) return 'expired';
  // 경로는 받은 그대로(이미 인코딩됨)를 한 번 풀어 다시 인코딩 — 클라이언트와 같은 모양이어야 한다
  const canonicalPath = rawPath
    .split('/')
    .map((p) => enc(decodeURIComponent(p)))
    .join('/');
  const q = [...params.entries()]
    .filter(([k]) => k !== 'X-Amz-Signature')
    .map(([k, v]) => [enc(k), enc(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const creq = [method, canonicalPath, q, `host:${host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const sts = ['AWS4-HMAC-SHA256', date, `${day}/${reg}/s3/aws4_request`, createHash('sha256').update(creq).digest('hex')].join('\n');
  let k: Buffer = createHmac('sha256', 'AWS4' + secret).update(day).digest();
  for (const part of [reg, 's3', 'aws4_request']) k = createHmac('sha256', k).update(part).digest();
  const want = createHmac('sha256', k).update(sts).digest('hex');
  return want === sig ? null : 'SignatureDoesNotMatch';
}

export async function startFakeS3(opts: { bucket: string; accessKeyId: string; secret: string; region?: string }): Promise<FakeS3> {
  const region = opts.region ?? 'us-east-1';
  const objects = new Map<string, Buffer>();
  const requests: FakeS3Request[] = [];
  const state = { missingCode: 404 as 404 | 403, failPuts: false, holdPuts: false };
  let held: (() => void)[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const host = req.headers.host ?? '';
      const rawUrl = req.url ?? '/';
      const rawPath = rawUrl.split('?')[0];
      let style: 'path' | 'virtual';
      let bucket: string;
      let key: string;
      if (host.startsWith(opts.bucket + '.')) {
        style = 'virtual';
        bucket = opts.bucket;
        key = decodeURIComponent(rawPath.slice(1));
      } else {
        style = 'path';
        const [, b, ...rest] = rawPath.split('/');
        bucket = decodeURIComponent(b ?? '');
        key = rest.map(decodeURIComponent).join('/');
      }
      const method = req.method ?? 'GET';
      const bad = verifySigV4Query(method, host, rawUrl, (a) => (a === opts.accessKeyId ? opts.secret : undefined), region);
      const rec: FakeS3Request = { method, bucket, key, style, ok: !bad, headers: req.headers };
      requests.push(rec);
      const send = (status: number, body?: Buffer | string, headers: Record<string, string> = {}) => {
        res.writeHead(status, headers);
        res.end(method === 'HEAD' ? undefined : body);
      };
      if (bad) return send(403, xml(bad === 'InvalidAccessKeyId' ? bad : 'SignatureDoesNotMatch'));
      if (bucket !== opts.bucket) return send(404, xml('NoSuchBucket'));
      if (method === 'PUT') {
        if (req.headers['content-length'] === undefined) return send(411, xml('MissingContentLength'));
        if (state.failPuts) return send(500, xml('InternalError'));
        const finish = () => {
          objects.set(key, Buffer.concat(chunks));
          send(200, '', { etag: '"x"' });
        };
        if (state.holdPuts) return void held.push(finish);
        return finish();
      }
      if (method === 'GET' || method === 'HEAD') {
        const o = objects.get(key);
        if (!o) return send(state.missingCode, xml(state.missingCode === 404 ? 'NoSuchKey' : 'AccessDenied'));
        return send(200, o, { 'content-length': String(o.length) });
      }
      if (method === 'DELETE') {
        objects.delete(key);
        return send(204);
      }
      send(405, xml('MethodNotAllowed'));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    port,
    objects,
    requests,
    get missingCode() {
      return state.missingCode;
    },
    set missingCode(v) {
      state.missingCode = v;
    },
    get holdPuts() {
      return state.holdPuts;
    },
    set holdPuts(v) {
      state.holdPuts = v;
    },
    releasePuts() {
      state.holdPuts = false;
      const h = held;
      held = [];
      for (const f of h) f();
    },
    get failPuts() {
      return state.failPuts;
    },
    set failPuts(v) {
      state.failPuts = v;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
