// RunPod API 클라이언트 — 여기서만 RunPod 로 요청을 보낸다. REST v2(api.runpod.io/v2) 하나만 쓴다(v1 은 2026-11-15 폐기, GraphQL 은 2027 년 초 폐기 예정).
// 키는 모든 호출에 `Authorization: Bearer` 머리글로만 — URL(?api_key=)에 넣지 않는다(프록시·로그·오류에 남지 않게).
// 주소는 AXLAB_RUNPOD_API(시험의 가짜 서버), 없으면 공식 주소. 모든 호출 20초 제한(RunPod 가 응답을 멈추는 일이 있다).
// 호출 한도(계정마다 분당 180회)에 걸리면(429) Retry-After 만큼 기다려 두 번까지 다시 — 받아들여지지 않은 요청이라 파드 만들기도 안전하다.
// 오류는 RunpodError(kind)로 분류한다: auth(키 무효) · no_stock(재고 없음) · quota(한도·잔액) · transient(연결·시간 초과·5xx·429) ·
// not_found · conflict(지금은 지울 수 없음 — 만든 지 5분 안 된 볼륨) · invalid(그 밖의 거부).
// 오류 문구에는 키·RunPod 응답 본문을 넣지 않는다(로그에는 RunPod 문구 앞부분만, 로거가 가림).
import { RUNPOD_CPU_FLAVORS, RUNPOD_CPU_VCPU, RUNPOD_MIN_CUDA, runpodImageInfo, type RunpodCloud } from '@/lib/runpod';
import { log } from '../log';

export const RUNPOD_API = 'https://api.runpod.io/v2';
export const RUNPOD_TIMEOUT_MS = 20_000;
/** 429 를 만났을 때 기다려 주는 최대 시간 — Retry-After 가 더 길면 바로 transient */
export const RUNPOD_RETRY_WAIT_MS = 15_000;
const RATE_RETRIES = 2;
/** 목록 쪽수 상한(쪽마다 최대 1000개) — 커서가 끝나지 않으면 잘린 목록으로 일하지 않고 오류 */
const MAX_PAGES = 50;
/** 파드 안 작업 폴더(이미지 Jupyter root_dir) — 네트워크 볼륨도 여기 붙인다 */
export const WORKSPACE_MOUNT = '/workspace';

const apiBase = () => (process.env.AXLAB_RUNPOD_API?.trim() || RUNPOD_API).replace(/\/+$/, '');

export type RunpodErrorKind = 'auth' | 'no_stock' | 'quota' | 'transient' | 'not_found' | 'conflict' | 'invalid';

export class RunpodError extends Error {
  constructor(
    public kind: RunpodErrorKind,
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'RunpodError';
  }
}

// RunPod 문구 → 분류(대소문자 무시). 알려진 재고 문구: "There are no longer any instances available with the requested specifications…",
// "This machine does not have the resources to deploy your pod", "no instances …", "not enough …"
const AUTH_RE = /unauthori[sz]ed|not authenticated|invalid api key|api key is (invalid|missing)|forbidden/i;
const NO_STOCK_RE = /no longer any instances available|does not have (the |enough )?resources|no (longer )?(any )?instances|instances? (are )?not available|no (gpus?|machines?|hosts?) (are )?(available|found)|not enough|out of stock|could not find any (pods?|machines?)|insufficient (capacity|resources)/i;
const QUOTA_RE = /balance|insufficient funds|credits?\b|spend(ing)? limit|quota|limit (reached|exceeded)|maximum (number|count) of|too many (pods|volumes)/i;

function classify(status: number, messages: string[]): RunpodErrorKind {
  const text = messages.join(' ');
  // 호출 한도 문구("rate limit exceeded …")가 계정 한도로 읽히지 않게 먼저 본다
  if (status === 429) return 'transient';
  if (status === 401 || status === 403 || AUTH_RE.test(text)) return 'auth';
  if (NO_STOCK_RE.test(text)) return 'no_stock';
  if (status === 402 || QUOTA_RE.test(text)) return 'quota';
  if (status >= 500) return 'transient';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  return 'invalid';
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};

/** RunPod 응답 본문(RFC 9457: title·detail·errors)에서 사람이 읽을 문구만 */
function messagesOf(body: unknown): string[] {
  if (!isObj(body)) return typeof body === 'string' ? [body] : [];
  const errors = Array.isArray(body.errors) ? body.errors.map((x) => (isObj(x) ? str(x.detail) || str(x.message) : str(x))) : [];
  return [str(body.detail), ...errors, str(body.title)].filter(Boolean);
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
function checkId(id: string): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new RunpodError('invalid', 0, 'Invalid RunPod id');
  return id;
}

export interface GpuType {
  id: string;
  displayName: string;
  memoryInGb: number;
  secureCloud: boolean;
  communityCloud: boolean;
  securePrice: number;
  communityPrice: number;
}

export interface DataCenter {
  id: string;
  name: string;
  location: string;
  /** 네트워크 볼륨을 만들 수 있음(datacenters() 는 만들 수 있는 곳만 돌려준다) */
  storageSupport: boolean;
}

/** 이미지가 CUDA(cu128) 빌드라 NVIDIA GPU 만 쓸 수 있다 — AMD(Instinct·Radeon) 등은 목록·저장에서 뺀다 */
export const isNvidiaGpu = (id: string, displayName = ''): boolean => /^NVIDIA /.test(id) && !/\b(AMD|Instinct|Radeon)\b/i.test(`${id} ${displayName}`);

export interface DeploySpec {
  /** 파드 이름 — 정리기가 접두사(axlab-<서버 id>-)로 찾는다 */
  name: string;
  /** 공개 이미지 2종 중 하나(@/lib/runpod RUNPOD_IMAGES) */
  image: string;
  /** GPU 이미지면 필수 — 한 번에 한 종류(재고 순회는 부르는 쪽) */
  gpuTypeId?: string;
  cloudType: RunpodCloud;
  diskGb: number;
  env: Record<string, string>;
  networkVolumeId?: string;
  dataCenterId?: string;
}

export interface DeployedPod {
  id: string;
  /** PROVISIONING · STARTING · RUNNING · EXITED · ERROR · TERMINATED */
  status: string;
  costPerHr: number;
}

export interface PodInfo {
  id: string;
  name: string;
  /** PROVISIONING · STARTING · RUNNING · EXITED · ERROR · TERMINATED */
  status: string;
  costPerHr: number;
  /** 배치된 데이터센터(있으면) — 준비 감시 로그용 */
  dataCenterId?: string;
}

export interface NetworkVolume {
  id: string;
  name: string;
  sizeGb: number;
  dataCenterId: string;
}

const toPod = (p: Record<string, unknown>): PodInfo => ({
  id: str(p.id), name: str(p.name), status: str(p.status), costPerHr: num(p.cost),
  ...(str(p.dataCenterId) ? { dataCenterId: str(p.dataCenterId) } : {}),
});
const toVolume = (v: Record<string, unknown>): NetworkVolume => ({ id: str(v.id), name: str(v.name), sizeGb: num(v.size), dataCenterId: str(v.dataCenter) });

const REGION_LABEL: Record<string, string> = {
  NORTH_AMERICA: '북미', SOUTH_AMERICA: '남미', EUROPE: '유럽', ASIA: '아시아', MIDDLE_EAST: '중동', AFRICA: '아프리카', OCEANIA: '오세아니아',
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function runpodApi(key: string, opts: { timeoutMs?: number; retryWaitMs?: number } = {}) {
  const timeoutMs = opts.timeoutMs ?? RUNPOD_TIMEOUT_MS;
  const retryWaitMs = opts.retryWaitMs ?? RUNPOD_RETRY_WAIT_MS;

  async function send(op: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: unknown; retryAfterMs: number }> {
    let res: Response;
    try {
      res = await fetch(apiBase() + path, {
        method,
        headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      log.warn('runpod unreachable', { op });
      throw new RunpodError('transient', 0, 'RunPod unreachable');
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      // 본문을 읽다 시간 초과·연결 끊김 — 상태 코드가 2xx 여도 일시 오류
      log.warn('runpod body read failed', { op, status: res.status });
      throw new RunpodError('transient', res.status, 'RunPod unreachable');
    }
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text.slice(0, 200);
      }
    }
    const after = Number(res.headers.get('retry-after') ?? NaN);
    return { status: res.status, data, retryAfterMs: Number.isFinite(after) && after >= 0 ? after * 1000 : 1000 };
  }

  function fail(op: string, status: number, data: unknown): never {
    const messages = messagesOf(data);
    const kind = classify(status, messages);
    log.warn('runpod error', { op, status, kind, detail: messages.join('; ').slice(0, 200) });
    throw new RunpodError(kind, status, `RunPod ${op} failed (${kind})`);
  }

  async function call(op: string, method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<unknown> {
    for (let tries = 0; ; tries++) {
      const { status, data, retryAfterMs } = await send(op, method, path, body);
      if (okStatuses.includes(status)) return null;
      if (status >= 200 && status < 300) return data;
      if (status !== 429 || tries >= RATE_RETRIES || retryAfterMs > retryWaitMs) fail(op, status, data);
      log.warn('runpod rate limited — waiting', { op, waitMs: retryAfterMs });
      await sleep(retryAfterMs);
    }
  }

  const bad = (op: string): never => {
    throw new RunpodError('invalid', 200, `RunPod ${op} failed (invalid)`);
  };

  /** 목록 끝까지(커서) — 모양이 틀리거나 커서가 이어지지 않으면 오류. 잘린 목록을 온전한 것으로 돌려주지 않는다(정리기가 파드를 잃지 않게) */
  async function listAll(op: string, path: string, field: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    let cursor = '';
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await call(op, 'GET', path + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
      if (!isObj(r) || !Array.isArray(r[field])) return bad(op);
      out.push(...(r[field] as unknown[]).filter(isObj));
      const pg = isObj(r.pagination) ? r.pagination : {};
      if (pg.hasNextPage !== true) return out;
      const next = str(pg.nextCursor);
      if (!next || next === cursor) return bad(op);
      cursor = next;
    }
    return bad(op);
  }

  return {
    /** 키 확인(연결 시험) — 계정 id 만 돌려준다(응답의 이메일은 버린다) */
    async account(): Promise<{ id: string }> {
      const d = await call('account', 'GET', '/account');
      if (!isObj(d) || !str(d.id)) throw new RunpodError('auth', 200, 'RunPod account failed (auth)');
      return { id: str(d.id) };
    },

    async gpuTypes(): Promise<GpuType[]> {
      const list = await listAll('gpuTypes', '/catalog/gpus', 'gpus');
      return list
        .filter((g) => str(g.id) && isNvidiaGpu(str(g.id), str(g.name)))
        .map((g) => {
          const price = isObj(g.price) ? g.price : {};
          const [secureCloud, communityCloud] = [g.secure === true, g.community === true];
          return {
            id: str(g.id),
            displayName: str(g.name) || str(g.id),
            memoryInGb: num(g.memory),
            secureCloud,
            communityCloud,
            // 제공하지 않는 클라우드에도 자리 채움 가격이 온다 — 0 으로
            securePrice: secureCloud ? num(price.secure) : 0,
            communityPrice: communityCloud ? num(price.community) : 0,
          };
        })
        .sort((a, b) => b.memoryInGb - a.memoryInGb || a.id.localeCompare(b.id));
    },

    /** 네트워크 볼륨을 만들 수 있는 데이터센터(networkVolumeTypes 가 있는 곳만) */
    async datacenters(): Promise<DataCenter[]> {
      const list = await listAll('datacenters', '/catalog/datacenters', 'dataCenters');
      return list
        .filter((c) => str(c.id) && Array.isArray(c.networkVolumeTypes) && c.networkVolumeTypes.length > 0)
        .map((c) => ({ id: str(c.id), name: str(c.name) || str(c.id), location: REGION_LABEL[str(c.region)] ?? '', storageSupport: true }));
    },

    async deployPod(spec: DeploySpec): Promise<DeployedPod> {
      const info = runpodImageInfo(spec.image);
      if (!info) throw new RunpodError('invalid', 0, 'Unknown image');
      if (info.flavor === 'gpu' && !spec.gpuTypeId) throw new RunpodError('invalid', 0, 'GPU type required');
      const base = {
        name: spec.name,
        image: spec.image,
        disk: spec.diskGb,
        ports: info.ports.map((p) => `${p}/http`),
        env: { ...spec.env },
        ...(spec.networkVolumeId ? { mounts: { network: [{ volumeId: spec.networkVolumeId, path: WORKSPACE_MOUNT }] } } : {}),
        ...(spec.dataCenterId ? { dataCenterIds: [spec.dataCenterId] } : {}),
      };
      const create = async (compute: Record<string, unknown>): Promise<DeployedPod> => {
        let r: unknown;
        try {
          r = await call('deployPod', 'POST', '/pods', { ...base, ...compute });
        } catch (e) {
          // 만들기의 409 = 계정 등급의 동시 GPU·vCPU 한도
          if (e instanceof RunpodError && e.kind === 'conflict') throw new RunpodError('quota', e.status, 'RunPod deployPod failed (quota)');
          throw e;
        }
        if (!isObj(r) || !str(r.id)) return bad('deployPod');
        return { id: str(r.id), status: str(r.status) || 'PROVISIONING', costPerHr: num(r.cost) };
      };
      if (info.flavor === 'gpu')
        return create({ cloud: spec.cloudType, gpu: { id: spec.gpuTypeId, count: 1, minCudaVersion: RUNPOD_MIN_CUDA, minVcpuCountPerGpu: 2 } });
      // CPU 파드는 보안 클라우드만 — COMMUNITY 를 받아도 SECURE 로. 종류는 하나씩만 요청할 수 있어 싼 것부터 재고를 찾는다
      let last: unknown;
      for (const id of RUNPOD_CPU_FLAVORS) {
        try {
          return await create({ cloud: 'SECURE', cpu: { id, vcpuCount: RUNPOD_CPU_VCPU } });
        } catch (e) {
          if (!(e instanceof RunpodError && e.kind === 'no_stock')) throw e;
          last = e;
        }
      }
      throw last;
    },

    /** 없으면(404) null */
    async podStatus(id: string): Promise<PodInfo | null> {
      const r = await call('podStatus', 'GET', '/pods/' + checkId(id), undefined, [404]);
      if (r === null) return null;
      if (!isObj(r) || !str(r.id)) return bad('podStatus');
      return toPod(r);
    },

    /** 파드 삭제(정지 = 삭제). 이미 없으면(404) 성공으로 본다 */
    async terminatePod(id: string): Promise<void> {
      await call('terminatePod', 'DELETE', '/pods/' + checkId(id), undefined, [404]);
    },

    /** 이름이 prefix 로 시작하는 파드 */
    async listPods(prefix: string): Promise<PodInfo[]> {
      if (!prefix) throw new RunpodError('invalid', 0, 'Prefix required');
      return (await listAll('listPods', '/pods', 'pods')).map(toPod).filter((p) => p.id && p.name.startsWith(prefix));
    },

    async createVolume(v: { name: string; sizeGb: number; dataCenterId: string }): Promise<NetworkVolume> {
      const r = await call('createVolume', 'POST', '/network-volumes', { name: v.name, size: v.sizeGb, dataCenter: v.dataCenterId });
      if (!isObj(r) || !str(r.id)) return bad('createVolume');
      const got = toVolume(r);
      return { ...got, sizeGb: got.sizeGb || v.sizeGb, dataCenterId: got.dataCenterId || v.dataCenterId };
    },

    /** 이름이 prefix 로 시작하는 네트워크 볼륨(맞추기 — 기록에 없는 볼륨 찾기) */
    async listVolumes(prefix: string): Promise<NetworkVolume[]> {
      if (!prefix) throw new RunpodError('invalid', 0, 'Prefix required');
      return (await listAll('listVolumes', '/network-volumes', 'networkVolumes')).map(toVolume).filter((v) => v.id && v.name.startsWith(prefix));
    },

    /** 이미 없으면(404) 성공으로 본다. 만든 지 5분이 안 됐으면 conflict */
    async deleteVolume(id: string): Promise<void> {
      await call('deleteVolume', 'DELETE', '/network-volumes/' + checkId(id), undefined, [404]);
    },
  };
}

export type RunpodApi = ReturnType<typeof runpodApi>;
