import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTempDb } from './helpers/db';
import { startFakeRunpod, type FakeRunpod } from './helpers/fake-runpod';

// RunPod API 클라이언트(src/server/runpod/api.ts): Bearer 머리글만(URL 에 키 없음), 오류 분류, 파드 만들기 본문(GPU minCudaVersion·CPU 종류 순회),
// 목록 커서, 호출 한도(429) 다시, 파드·볼륨 조작, 20초 제한(시험에선 짧게), 로그·오류에 키 없음.
const tmp = withTempDb();
const KEY = 'rpa_' + 'TESTKEY0123456789ABCDEFGHIJKLMNOP';
let fake: FakeRunpod;
beforeAll(async () => {
  fake = await startFakeRunpod(KEY);
});
afterAll(async () => {
  await fake.close();
  delete process.env.AXLAB_RUNPOD_API;
  tmp.cleanup();
});
beforeEach(() => fake.reset());

const { runpodApi, RunpodError, RUNPOD_TIMEOUT_MS } = await import('@/server/runpod/api');
const { flushLog } = await import('@/server/log');
const api = runpodApi(KEY);
const CPU = 'baem1n/lms-runpod-cpu-lab:261108';
const GPU = 'baem1n/lms-runpod-gpu-lab:261108';

const kindOf = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return 'ok';
  } catch (e) {
    if (e instanceof RunpodError) return e.kind;
    throw e;
  }
};

test('모든 호출이 Authorization: Bearer 만 쓰고 URL·본문에 키가 없다', async () => {
  await api.account();
  await api.gpuTypes();
  await api.datacenters();
  const pod = await api.deployPod({ name: 'axlab-s-a', image: CPU, cloudType: 'SECURE', diskGb: 20, env: { A: '1' } });
  await api.deployPod({ name: 'axlab-s-b', image: GPU, gpuTypeId: 'NVIDIA A40', cloudType: 'SECURE', diskGb: 40, env: {} });
  await api.podStatus(pod.id);
  await api.listPods('axlab-s-');
  await api.terminatePod(pod.id);
  const v = await api.createVolume({ name: 'axlab-v', sizeGb: 10, dataCenterId: 'EU-RO-1' });
  await api.deleteVolume(v.id);
  expect(fake.calls.length).toBe(10);
  for (const c of fake.calls) {
    expect(c.auth).toBe(`Bearer ${KEY}`);
    expect(c.url).not.toContain(KEY);
    expect(c.url).not.toMatch(/api_key/i);
    expect(JSON.stringify(c.body ?? {})).not.toContain(KEY);
  }
  expect(RUNPOD_TIMEOUT_MS).toBe(20_000);
});

describe('파드 만들기', () => {
  test('GPU 이미지: gpu.minCudaVersion 12.8, allowedCudaVersions 없음, 볼륨은 mounts.network', async () => {
    const r = await api.deployPod({ name: 'axlab-s-g', image: GPU, gpuTypeId: 'NVIDIA A40', cloudType: 'COMMUNITY', diskGb: 40, env: { JUPYTER_TOKEN: 't', N: '1' }, networkVolumeId: 'vol9', dataCenterId: 'EU-RO-1' });
    expect(r).toEqual({ id: 'gpu1', status: 'PROVISIONING', costPerHr: 0.69 });
    const c = fake.calls.at(-1)!;
    expect(c).toMatchObject({ method: 'POST', path: '/v2/pods' });
    expect(c.body).toEqual({
      name: 'axlab-s-g', image: GPU, cloud: 'COMMUNITY', disk: 40, ports: ['8888/http', '8080/http'], env: { JUPYTER_TOKEN: 't', N: '1' },
      gpu: { id: 'NVIDIA A40', count: 1, minCudaVersion: '12.8', minVcpuCountPerGpu: 2 },
      mounts: { network: [{ volumeId: 'vol9', path: '/workspace' }] }, dataCenterIds: ['EU-RO-1'],
    });
  });

  test('CPU 이미지: cpu 종류·vCPU 2, COMMUNITY 를 줘도 SECURE, 볼륨이 없으면 mounts·데이터센터 칸 없음', async () => {
    const r = await api.deployPod({ name: 'axlab-s-c', image: CPU, cloudType: 'COMMUNITY', diskGb: 20, env: { A: '1' } });
    expect(r).toEqual({ id: 'cpu1', status: 'PROVISIONING', costPerHr: 0.06 });
    expect(fake.calls.at(-1)!.body).toEqual({ name: 'axlab-s-c', image: CPU, cloud: 'SECURE', disk: 20, ports: ['8888/http', '8080/http'], env: { A: '1' }, cpu: { id: 'cpu3c', vcpuCount: 2 } });
  });

  test('CPU 재고 없음이면 다음 종류로, 다른 오류면 바로 멈춘다', async () => {
    const spec = { name: 'x', image: CPU, cloudType: 'SECURE' as const, diskGb: 20, env: {} };
    const ids = () => fake.calls.map((c) => (c.body!.cpu as { id: string }).id);
    const none = { status: 400, body: { detail: 'There are no longer any instances available with the requested specifications.' } };
    fake.deploy = (b) => ((b.cpu as { id: string }).id === 'cpu3g' ? undefined : none);
    expect((await api.deployPod(spec)).id).toBe('cpu1');
    expect(ids()).toEqual(['cpu3c', 'cpu5c', 'cpu3g']);
    fake.reset();
    fake.deploy = () => none;
    expect(await kindOf(() => api.deployPod(spec))).toBe('no_stock');
    expect(ids()).toEqual(['cpu3c', 'cpu5c', 'cpu3g', 'cpu5g']);
    fake.reset();
    fake.deploy = () => ({ status: 500, body: {} });
    expect(await kindOf(() => api.deployPod(spec))).toBe('transient');
    expect(ids()).toEqual(['cpu3c']);
  });

  test('목록 밖 이미지·GPU 종류 없는 GPU 이미지는 보내지 않는다', async () => {
    expect(await kindOf(() => api.deployPod({ name: 'x', image: 'evil/image:latest', cloudType: 'SECURE', diskGb: 20, env: {} }))).toBe('invalid');
    expect(await kindOf(() => api.deployPod({ name: 'x', image: GPU, cloudType: 'SECURE', diskGb: 40, env: {} }))).toBe('invalid');
    expect(fake.calls).toHaveLength(0);
  });
});

describe('오류 분류', () => {
  test('키 무효: 401', async () => {
    const bad = runpodApi('rpa_WRONGWRONGWRONGWRONGWRONG');
    expect(await kindOf(() => bad.account())).toBe('auth');
    expect(await kindOf(() => bad.listPods('axlab-'))).toBe('auth');
    expect(await kindOf(() => bad.deployPod({ name: 'x', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} }))).toBe('auth');
  });

  test('재고 없음: RunPod 문구', async () => {
    fake.deploy = () => ({ status: 400, body: { title: 'Bad Request', status: 400, detail: 'There are no longer any instances available with the requested specifications. Please refresh and try again.' } });
    expect(await kindOf(() => api.deployPod({ name: 'x', image: GPU, gpuTypeId: 'NVIDIA A40', cloudType: 'SECURE', diskGb: 40, env: {} }))).toBe('no_stock');
    for (const msg of ['There are no instances currently available', 'This machine does not have the resources to deploy your pod.', 'NOT ENOUGH free GPUs on host', 'No Instances matched', 'no longer any instances available']) {
      fake.rest.set('POST /pods', { status: 400, body: { detail: msg } });
      expect(await kindOf(() => api.deployPod({ name: 'x', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} })), msg).toBe('no_stock');
    }
    fake.rest.set('POST /pods', { status: 400, body: { detail: 'invalid imageName' } });
    expect(await kindOf(() => api.deployPod({ name: 'x', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} }))).toBe('invalid');
  });

  test('한도: 잔액·지출 한도 문구, 402, 만들기의 409(계정 등급 한도)', async () => {
    fake.deploy = () => ({ status: 400, body: { detail: 'Your balance is too low to deploy this pod' } });
    expect(await kindOf(() => api.deployPod({ name: 'x', image: GPU, gpuTypeId: 'NVIDIA A40', cloudType: 'SECURE', diskGb: 40, env: {} }))).toBe('quota');
    fake.rest.set('POST /pods', { status: 402, body: {} });
    expect(await kindOf(() => api.deployPod({ name: 'x', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} }))).toBe('quota');
    fake.rest.set('POST /pods', { status: 409, body: { title: 'Conflict', status: 409, detail: 'tier' } });
    expect(await kindOf(() => api.deployPod({ name: 'x', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} }))).toBe('quota');
    fake.rest.set('POST /network-volumes', { status: 400, body: { detail: 'Spend limit exceeded' } });
    expect(await kindOf(() => api.createVolume({ name: 'v', sizeGb: 10, dataCenterId: 'EU-RO-1' }))).toBe('quota');
  });

  test('일시 오류: 5xx·429·연결 안 됨·시간 초과', async () => {
    fake.rest.set('GET /pods', { status: 503, body: {} });
    expect(await kindOf(() => api.listPods('axlab-'))).toBe('transient');
    fake.rest.set('GET /pods', { delayMs: 300, body: { pods: [] } });
    expect(await kindOf(() => runpodApi(KEY, { timeoutMs: 50 }).listPods('axlab-'))).toBe('transient');
    // 머리글(200)은 왔는데 본문을 읽다 시간 초과 — invalid 가 아니라 transient
    fake.rest.set('GET /account', { body: { id: 'u' }, bodyDelayMs: 300 });
    expect(await kindOf(() => runpodApi(KEY, { timeoutMs: 80 }).account())).toBe('transient');
    fake.rest.set('GET /pods', { body: { pods: [] }, bodyDelayMs: 300 });
    expect(await kindOf(() => runpodApi(KEY, { timeoutMs: 80 }).listPods('axlab-'))).toBe('transient');
    const prev = process.env.AXLAB_RUNPOD_API;
    process.env.AXLAB_RUNPOD_API = 'http://127.0.0.1:1/v2';
    try {
      expect(await kindOf(() => api.listPods('axlab-'))).toBe('transient');
    } finally {
      process.env.AXLAB_RUNPOD_API = prev;
    }
  });

  test('호출 한도(429): Retry-After 만큼 기다려 두 번까지 다시, 너무 길거나 계속되면 transient(계정 한도로 읽지 않음)', async () => {
    const limited = (after: string) => ({ status: 429, headers: { 'retry-after': after }, body: { title: 'Too Many Requests', status: 429, detail: 'rate limit exceeded for the minute window' } });
    const spec = { name: 'x', image: CPU, cloudType: 'SECURE' as const, diskGb: 20, env: {} };
    let n = 0;
    fake.deploy = () => (++n < 3 ? limited('0') : undefined);
    expect((await api.deployPod(spec)).id).toBe('cpu1');
    expect(n).toBe(3);
    fake.reset();
    fake.deploy = () => limited('0');
    expect(await kindOf(() => api.deployPod(spec))).toBe('transient');
    expect(fake.calls).toHaveLength(3);
    fake.reset();
    fake.deploy = () => limited('60');
    expect(await kindOf(() => api.deployPod(spec))).toBe('transient');
    expect(fake.calls).toHaveLength(1);
  });

  test('오류 문구·로그에 키·응답 본문이 없다', async () => {
    fake.rest.set('POST /pods', { status: 400, body: { detail: `bad request echo ${KEY}` } });
    let msg = '';
    try {
      await api.deployPod({ name: 'x', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/RunPod deployPod failed/);
    expect(msg).not.toContain(KEY);
    expect(msg).not.toContain('echo');
    await flushLog();
    const f = join(tmp.dir, 'logs', 'axlab.log');
    const text = existsSync(f) ? readFileSync(f, 'utf8') : '';
    expect(text).toContain('runpod error');
    expect(text).not.toContain(KEY);
  });
});

describe('조회·정리', () => {
  test('podStatus: 있으면 상태·단가, 없으면 null. terminate/deleteVolume 404 는 성공', async () => {
    const p = await api.deployPod({ name: 'axlab-s-1', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} });
    expect(await api.podStatus(p.id)).toEqual({ id: p.id, name: 'axlab-s-1', status: 'RUNNING', costPerHr: 0.06 });
    await api.terminatePod(p.id);
    expect(fake.calls.at(-1)).toMatchObject({ method: 'DELETE', path: `/v2/pods/${p.id}` });
    expect(await api.podStatus(p.id)).toBeNull();
    await expect(api.terminatePod(p.id)).resolves.toBeUndefined();
    fake.rest.set('DELETE /network-volumes/gone1', { status: 404, body: {} });
    await expect(api.deleteVolume('gone1')).resolves.toBeUndefined();
    // 만든 지 5분 안 된 볼륨
    fake.rest.set('DELETE /network-volumes/new1', { status: 409, body: { detail: 'created less than five minutes ago' } });
    expect(await kindOf(() => api.deleteVolume('new1'))).toBe('conflict');
  });

  test('id 모양이 이상하면 요청하지 않는다(경로 주입)', async () => {
    expect(await kindOf(() => api.podStatus('../networkvolumes'))).toBe('invalid');
    expect(await kindOf(() => api.terminatePod('a/b'))).toBe('invalid');
    expect(await kindOf(() => api.deleteVolume(''))).toBe('invalid');
    expect(fake.calls).toHaveLength(0);
  });

  test('listPods: 접두사로 거른다', async () => {
    await api.deployPod({ name: 'axlab-srvA-1', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} });
    await api.deployPod({ name: 'axlab-srvB-1', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} });
    await api.deployPod({ name: 'mine', image: CPU, cloudType: 'SECURE', diskGb: 20, env: {} });
    expect((await api.listPods('axlab-srvA-')).map((p) => p.name)).toEqual(['axlab-srvA-1']);
  });

  test('목록은 커서를 끝까지 따라가고, 이어지지 않으면 잘린 목록 대신 오류', async () => {
    fake.pageSize = 2;
    for (let i = 0; i < 5; i++) fake.pods.push({ id: 'p' + i, name: 'axlab-s-' + i, status: 'RUNNING', cost: 0.06 });
    expect((await api.listPods('axlab-s-')).map((p) => p.id)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
    expect(fake.calls.map((c) => c.url)).toEqual(['/v2/pods', '/v2/pods?cursor=2', '/v2/pods?cursor=4']);
    fake.rest.set('GET /pods', { body: { pods: [], pagination: { hasNextPage: true, nextCursor: null } } });
    expect(await kindOf(() => api.listPods('axlab-'))).toBe('invalid');
    fake.rest.set('GET /pods', { body: { pods: [], pagination: { hasNextPage: true, nextCursor: 'same' } } });
    expect(await kindOf(() => api.listPods('axlab-'))).toBe('invalid');
    fake.rest.set('GET /pods', { body: [] });
    expect(await kindOf(() => api.listPods('axlab-'))).toBe('invalid');
  });

  test('listVolumes: 접두사로 거른다(크기·데이터센터 포함), 접두사 없으면 요청하지 않는다', async () => {
    await api.createVolume({ name: 'axlab-srvA-vol-1', sizeGb: 10, dataCenterId: 'EU-RO-1' });
    await api.createVolume({ name: 'other', sizeGb: 10, dataCenterId: 'EU-RO-1' });
    expect(await api.listVolumes('axlab-srvA-vol-')).toMatchObject([{ name: 'axlab-srvA-vol-1', sizeGb: 10, dataCenterId: 'EU-RO-1' }]);
    expect(await kindOf(() => api.listVolumes(''))).toBe('invalid');
  });

  test('createVolume: 이름·크기·데이터센터를 보내고 id 를 받는다', async () => {
    const v = await api.createVolume({ name: 'axlab-abc', sizeGb: 10, dataCenterId: 'EU-RO-1' });
    expect(v).toMatchObject({ name: 'axlab-abc', sizeGb: 10, dataCenterId: 'EU-RO-1' });
    expect(fake.calls.at(-1)!.body).toEqual({ name: 'axlab-abc', size: 10, dataCenter: 'EU-RO-1' });
  });

  test('gpuTypes: NVIDIA 만(AMD·unknown 뺌) 메모리 큰 순, 제공하지 않는 클라우드 가격은 0', async () => {
    const g = await api.gpuTypes();
    expect(g.map((x) => x.id)).toEqual(['NVIDIA A40', 'NVIDIA GeForce RTX 4090']);
    expect(g[0]).toMatchObject({ securePrice: 0.4, communityPrice: 0, secureCloud: true, communityCloud: false });
  });

  test('datacenters: 네트워크 볼륨을 만들 수 있는 곳만, 모양이 틀리거나 키 무효면 오류(숨기지 않음)', async () => {
    expect(await api.datacenters()).toEqual([{ id: 'EU-RO-1', name: 'EU-RO-1', location: '유럽', storageSupport: true }]);
    fake.rest.set('GET /catalog/datacenters', { body: { dataCenters: [{ id: 'A-B-1', networkVolumeTypes: null }, { id: 'C-D-1' }, { id: 'E-F-1', networkVolumeTypes: ['HIGH_PERFORMANCE'] }] } });
    expect((await api.datacenters()).map((d) => d.id)).toEqual(['E-F-1']);
    fake.rest.set('GET /catalog/datacenters', { body: {} });
    expect(await kindOf(() => api.datacenters())).toBe('invalid');
    fake.rest.clear();
    expect(await kindOf(() => runpodApi('rpa_WRONGWRONGWRONGWRONGWRONG').datacenters())).toBe('auth');
  });

  test('isNvidiaGpu: NVIDIA 접두사만, AMD·Instinct·Radeon 거부', async () => {
    const { isNvidiaGpu } = await import('@/server/runpod/api');
    expect(isNvidiaGpu('NVIDIA A40')).toBe(true);
    expect(isNvidiaGpu('AMD Instinct MI300X OAM')).toBe(false);
    expect(isNvidiaGpu('Radeon Pro')).toBe(false);
    expect(isNvidiaGpu('NVIDIA fake', 'AMD Radeon')).toBe(false);
    expect(isNvidiaGpu('nvidia a40')).toBe(false);
  });
});
