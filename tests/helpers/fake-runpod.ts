import { createServer, type IncomingMessage, type Server } from 'node:http';

// 가짜 RunPod — REST v2(/v2/...). AXLAB_RUNPOD_API 를 이 주소로 맞춘다. 응답 모양은 공식 OpenAPI(api.runpod.io/v2/openapi.json, 2026-12-29)와 실제 응답을 따른다.
// 받은 요청을 모두 남기고(url·Authorization·본문), 키가 다르면 401.
export interface FakeRunpodCall {
  method: string;
  url: string;
  path: string;
  auth: string;
  body: Record<string, unknown> | null;
}

/** delayMs: 머리글 전에 기다림, bodyDelayMs: 머리글을 보낸 뒤 본문 전에 기다림(본문 읽기 시간 초과 시험) */
export type FakeReply = { status?: number; headers?: Record<string, string>; body?: unknown; delayMs?: number; bodyDelayMs?: number };

export interface FakeRunpod {
  calls: FakeRunpodCall[];
  key: string;
  /** 파드 만들기 응답 바꾸기 — 요청 본문을 받아 응답(없으면 기본) */
  deploy: ((body: Record<string, unknown>) => FakeReply | undefined) | null;
  /** 목록 한 쪽 크기(커서 시험) */
  pageSize: number;
  /** 응답 바꾸기 — 'METHOD /path' 로(/v2 뺀 경로) */
  rest: Map<string, FakeReply>;
  pods: { id: string; name: string; status: string; cost: number }[];
  /** 네트워크 볼륨(POST 로 생기고 DELETE 로 사라진다) */
  volumes: { id: string; name: string; size: number; dataCenter: string }[];
  seq: number;
  reset(): void;
  close(): Promise<void>;
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((res) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => res(s));
  });

export async function startFakeRunpod(key: string): Promise<FakeRunpod> {
  const fake: FakeRunpod = {
    calls: [],
    key,
    deploy: null,
    pageSize: 1000,
    rest: new Map(),
    pods: [],
    volumes: [],
    seq: 0,
    reset() {
      fake.calls.length = 0;
      fake.key = key;
      fake.deploy = null;
      fake.pageSize = 1000;
      fake.rest.clear();
      fake.pods = [];
      fake.volumes = [];
      fake.seq = 0;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const url = req.url ?? '';
    const path = url.split('?')[0];
    const auth = String(req.headers.authorization ?? '');
    let body: Record<string, unknown> | null = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    fake.calls.push({ method: req.method ?? '', url, path, auth, body });
    const send = async (r: FakeReply) => {
      if (r.delayMs) await new Promise((x) => setTimeout(x, r.delayMs));
      if (res.destroyed) return;
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
      if (r.bodyDelayMs) {
        res.write('{');
        await new Promise((x) => setTimeout(x, r.bodyDelayMs));
        if (res.destroyed) return;
      }
      res.end(r.body === undefined ? '' : JSON.stringify(r.body));
    };
    const authed = auth === `Bearer ${fake.key}`;

    const problem = (status: number, title: string, detail: string) => send({ status, body: { title, status, detail } });
    const paged = (field: string, all: unknown[]) => {
      const from = Number(new URL(url, 'http://x').searchParams.get('cursor') ?? 0);
      const to = from + fake.pageSize;
      const hasNextPage = to < all.length;
      return send({ body: { [field]: all.slice(from, to), pagination: { hasNextPage, nextCursor: hasNextPage ? String(to) : null } } });
    };

    const rpath = path.replace(/^\/v2/, '');
    const route = `${req.method} ${rpath}`;
    const custom = fake.rest.get(route);
    if (custom) return send(custom);
    if (!authed) return problem(401, 'Unauthorized', 'Subject token is invalid or expired');
    if (route === 'GET /account') return send({ body: { id: 'user-1', email: 'owner@example.com' } });
    if (route === 'GET /catalog/gpus')
      return send({
        body: {
          gpus: [
            { id: 'unknown', name: 'unknown', memory: 0, secure: false, community: false, price: { secure: 0, community: 0 } },
            { id: 'NVIDIA GeForce RTX 4090', name: 'RTX 4090', manufacturer: 'NVIDIA', memory: 24, secure: true, community: true, price: { secure: 0.69, community: 0.34 } },
            { id: 'NVIDIA A40', name: 'A40', manufacturer: 'NVIDIA', memory: 48, secure: true, community: false, price: { secure: 0.4, community: 0.5 } },
            { id: 'AMD Instinct MI300X OAM', name: 'MI300X', manufacturer: 'AMD', memory: 192, secure: true, community: false, price: { secure: 2.5, community: 0.5 } },
          ],
        },
      });
    if (route === 'GET /catalog/datacenters')
      return send({
        body: {
          dataCenters: [
            { id: 'EU-RO-1', name: 'EU-RO-1', region: 'EUROPE', networkVolumeTypes: ['STANDARD'] },
            { id: 'US-XX-1', name: 'US-XX-1', region: 'NORTH_AMERICA', networkVolumeTypes: [] },
            { id: 'AP-IN-3', name: 'AP-IN-3', region: 'ASIA', networkVolumeTypes: [] },
          ],
        },
      });
    if (route === 'POST /pods') {
      const r = fake.deploy?.(body ?? {});
      if (r) return send(r);
      if (!!body?.gpu === !!body?.cpu) return problem(400, 'Bad Request', 'exactly one of `gpu` or `cpu` must be set');
      if (body?.cpu && Number(body.disk) > 20) return problem(400, 'Bad Request', 'Container Disk must be less than or equal to 20');
      const pod = { id: (body?.gpu ? 'gpu' : 'cpu') + ++fake.seq, name: String(body?.name), status: 'PROVISIONING', cost: body?.gpu ? 0.69 : 0.06 };
      fake.pods.push({ ...pod, status: 'RUNNING' });
      return send({ status: 201, body: pod });
    }
    if (route === 'GET /pods') return paged('pods', fake.pods);
    const pm = /^\/pods\/([^/]+)$/.exec(rpath);
    if (pm) {
      const p = fake.pods.find((x) => x.id === pm[1]);
      if (!p) return problem(404, 'Not Found', 'pod not found');
      if (req.method === 'GET') return send({ body: p });
      if (req.method === 'DELETE') {
        fake.pods = fake.pods.filter((x) => x !== p);
        return send({ status: 204 });
      }
    }
    if (route === 'POST /network-volumes') {
      if (Number(body?.size) < 10) return send({ status: 422, body: { title: 'Unprocessable Entity', status: 422, detail: 'Request validation failed.', errors: ['$.size: minimum: got ' + body?.size + ', want 10'] } });
      const v = { id: 'vol' + ++fake.seq, name: String(body?.name), size: Number(body?.size), dataCenter: String(body?.dataCenter) };
      fake.volumes.push(v);
      return send({ status: 201, body: v });
    }
    if (route === 'GET /network-volumes') return paged('networkVolumes', fake.volumes);
    const vm = /^\/network-volumes\/([^/]+)$/.exec(rpath);
    if (vm && req.method === 'DELETE') {
      fake.volumes = fake.volumes.filter((x) => x.id !== vm[1]);
      return send({ status: 204 });
    }
    return problem(404, 'Not Found', 'resource not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.AXLAB_RUNPOD_API = `${base}/v2`;
  return fake;
}
