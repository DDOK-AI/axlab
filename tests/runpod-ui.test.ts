import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import IdePane from '@/components/course/learn/IdePane';
import EnvSection from '@/components/course/settings/EnvSection';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi } from '@/lib/course/store';
import {
  RP_NO_PERSISTENCE_WARN, rpCommunityOff, rpDraftOf, rpDraftProblems, rpMoveGpu, rpSaveBody, rpScheduleEntries, rpScheduleRows, rpWithImage,
  type RpMineDto, type RpSettingsDto, type RpStaffPodDto,
} from '@/lib/course/runpod-view';
import { ENV_RESERVED_NOTE } from '@/lib/course/env';

// RunPod 화면(Task 5): 스토어 동작·상태 전이(설정 저장 왕복·학습 화면 열기·자리 대시보드 소켓), 보존 방식별 필수 칸 안내,
// 학습자 화면에 비밀·비용 없음, 환경 변수 예약 이름 행(안내 + 그대로 두기로 돌려보냄).

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let reply: (method: string, url: string, body: unknown) => Response;

beforeEach(() => {
  calls = [];
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method || 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    return reply(method, url, body);
  });
});
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 50));
  vi.unstubAllGlobals();
});

const CPU = 'baem1n/lms-runpod-cpu-lab:261108';
const GPU = 'baem1n/lms-runpod-gpu-lab:261108';
const SETTINGS: RpSettingsDto = {
  labBackend: 'runpod', image: CPU, gpuTypes: [], cloudType: 'SECURE', communityFallback: false, diskGb: 20, persistence: 'none', s3: null, volume: null,
  idleMinutes: 30, budgetUsd: 50, maxPods: 50, maxHours: 8, selfStart: false, started: false, schedule: [], saved: true,
};
const course = { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } };
const make = (role: 'staff' | 'student' = 'staff', extra: Record<string, unknown> = {}) =>
  createCourseStore({ viewerRole: role, initialTab: role === 'staff' ? 'settings' : 'learn', courseId: 'c1', course, labBackend: 'runpod', canEditCourse: role === 'staff', ...extra });
const render = (store: CourseStoreApi, el: ReactNode) => (store.getInitialState = store.getState, renderToString(createElement(CourseStoreProvider as (p: { store: CourseStoreApi; children?: ReactNode }) => ReactNode, { store }, el)));
const toasts = (store: CourseStoreApi) => {
  const out: string[] = [];
  store.subscribe((s, p) => { if (s.toast && s.toast !== p.toast) out.push(s.toast); });
  return out;
};
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('설정 초안·필수 칸 안내', () => {
  test('보존 방식별 필수 칸: S3 는 주소·버킷·접근 키·비밀 키(저장된 비밀 키가 있으면 비워도 됨), 볼륨은 데이터센터, 보존 없음은 없음', () => {
    const d = rpDraftOf(SETTINGS);
    expect(rpDraftProblems(d, SETTINGS)).toEqual({});
    const s3 = { ...d, persistence: 's3' as const };
    expect(rpDraftProblems(s3, SETTINGS).s3).toBe('S3 보존은 주소·버킷·접근 키·비밀 키를 모두 적어 주세요');
    const filled = { ...s3, s3: { ...s3.s3, endpoint: 'https://s3.example.com', bucket: 'b-1', accessKeyId: 'AK1' } };
    expect(rpDraftProblems(filled, SETTINGS).s3).toBeDefined();
    const withSecret = { ...SETTINGS, persistence: 's3' as const, s3: { endpoint: 'https://s3.example.com', bucket: 'b-1', region: 'us-east-1', accessKeyId: 'AK1', prefix: 'axlab', hasSecret: true, secretLast4: 'wxyz', unreadable: false } };
    expect(rpDraftProblems(filled, withSecret)).toEqual({});
    // 풀 수 없는 비밀 키는 다시 적어야 한다
    expect(rpDraftProblems(filled, { ...withSecret, s3: { ...withSecret.s3, unreadable: true } }).s3).toBeDefined();
    const vol = { ...d, persistence: 'volume' as const };
    expect(rpDraftProblems(vol, SETTINGS).volume).toBe('네트워크 볼륨 보존은 데이터센터를 골라 주세요');
    expect(rpDraftProblems({ ...vol, volume: { dataCenterId: 'EU-RO-1', sizeGb: '0' } }, SETTINGS)).toEqual({ volumeSize: '볼륨 크기는 10~500GB 사이로 적어 주세요' });
  });

  test('GPU 이미지는 GPU 하나 이상·디스크 기본 40, CPU 로 돌아가면 20·커뮤니티 꺼짐 / 커뮤니티 끄는 까닭 / 우선순위 옮기기', () => {
    const g = rpWithImage(rpDraftOf(SETTINGS), GPU);
    expect(g.diskGb).toBe('40');
    expect(rpDraftProblems(g, SETTINGS).gpuTypes).toBe('GPU 이미지는 GPU 종류를 하나 이상 골라 주세요');
    expect(rpCommunityOff(g)).toBe('');
    expect(rpCommunityOff({ ...g, persistence: 'volume' })).toBe('네트워크 볼륨은 보안 클라우드에서만 붙어요');
    const back = rpWithImage({ ...g, communityFallback: true }, CPU);
    expect(back).toMatchObject({ diskGb: '20', communityFallback: false });
    expect(rpCommunityOff(back)).toBe('CPU 파드는 보안 클라우드만 써요');
    expect(rpMoveGpu(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(rpMoveGpu(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });

  test('저장 본문: S3·볼륨 칸은 그 방식일 때만, 비밀 키는 새로 적었을 때만', () => {
    const d = rpDraftOf(SETTINGS);
    expect(rpSaveBody(d)).not.toHaveProperty('s3');
    const s3 = { ...d, persistence: 's3' as const, s3: { ...d.s3, endpoint: 'https://e', bucket: 'b', accessKeyId: 'k', secretAccessKey: '' } };
    expect(rpSaveBody(s3).s3).not.toHaveProperty('secretAccessKey');
    expect(rpSaveBody({ ...s3, s3: { ...s3.s3, secretAccessKey: 'SECRET123' } }).s3).toMatchObject({ secretAccessKey: 'SECRET123' });
    expect(rpSaveBody({ ...d, persistence: 'volume', volume: { dataCenterId: 'EU-RO-1', sizeGb: '10' } }).volume).toEqual({ dataCenterId: 'EU-RO-1', sizeGb: 10 });
  });

  test('예약 줄 ↔ 서버 모양 왕복(요일 정렬)', () => {
    const entries = [{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T12:00', prewarm: true }, { days: [3, 1], start: '13:00', end: '17:00', prewarm: false }];
    expect(rpScheduleEntries(rpScheduleRows(entries))).toEqual([entries[0], { days: [1, 3], start: '13:00', end: '17:00', prewarm: false }]);
  });
});

describe('과정 설정 스토어', () => {
  test('읽기 → 고치기 → 저장(PUT 본문) → 응답으로 저장값·초안 · 서버가 거절하면 문구를 그대로', async () => {
    let saved = { ...SETTINGS };
    reply = (m, url, body) => {
      if (url.endsWith('/runpod/settings') && m === 'GET') return Response.json({ settings: saved });
      if (url.endsWith('/runpod/settings') && m === 'PUT') {
        const b = body as Record<string, unknown>;
        if (b.persistence === 'volume') return Response.json({ error: '이 데이터센터는 네트워크 볼륨을 만들 수 없어요. 목록에서 골라 주세요' }, { status: 400 });
        saved = { ...saved, idleMinutes: Number(b.idleMinutes) };
        return Response.json({ settings: saved });
      }
      if (url.endsWith('/pyproject')) return Response.json({ pyproject: { source: 'none', version: null, hasUvLock: false, size: 0, updatedAt: null } });
      if (url.endsWith('/delivery')) return Response.json({ delivery: { mode: 'none', reason: 'no_public_url', shared: 'none', pyproject: 'none' } });
      return Response.json({}, { status: 404 });
    };
    const store = make();
    const t = toasts(store);
    await store.getState().rpLoadSettings();
    expect(store.getState().rp).toMatchObject({ status: 'ready', saved: SETTINGS });
    expect(store.getState().rpDelivery?.mode).toBe('none');
    store.getState().rpSetDraft({ idleMinutes: '45' });
    await store.getState().rpSave();
    expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ image: CPU, idleMinutes: 45, persistence: 'none', selfStart: false });
    expect(store.getState().rp.saved?.idleMinutes).toBe(45);
    expect(store.getState().rp.draft?.idleMinutes).toBe('45');
    expect(t).toContain('RunPod 실습 설정을 저장했어요');
    store.getState().rpSetDraft({ persistence: 'volume', volume: { dataCenterId: 'EU-RO-1', sizeGb: '10' } });
    await store.getState().rpSave();
    expect(store.getState().rp.err).toBe('이 데이터센터는 네트워크 볼륨을 만들 수 없어요. 목록에서 골라 주세요');
    expect(store.getState().rp.saved?.persistence).toBe('none');
  });

  test('실습 방식 바꾸기 → labBackend 가 바뀐다 · 준비 안 됐으면 서버 문구 토스트', async () => {
    reply = (_m, _u, body) => ((body as { labBackend: string }).labBackend === 'runpod'
      ? Response.json({ error: 'RunPod 으로 바꾸려면 먼저 RunPod 관리 키와 RunPod 실습 설정을 저장해 주세요' }, { status: 400 })
      : Response.json({ labBackend: 'client' }));
    const store = make('staff', { labBackend: 'runpod' });
    const t = toasts(store);
    await store.getState().rpSetBackend('client');
    expect(store.getState().labBackend).toBe('client');
    await store.getState().rpSetBackend('runpod');
    expect(store.getState().labBackend).toBe('client');
    expect(t.at(-1)).toBe('RunPod 으로 바꾸려면 먼저 RunPod 관리 키와 RunPod 실습 설정을 저장해 주세요');
  });

  test('예약 저장: 서버 검증 문구를 예약 칸에 그대로', async () => {
    reply = () => Response.json({ error: '예약 한 칸은 12시간까지예요' }, { status: 400 });
    const store = make();
    store.getState().rpSetSchedule(rpScheduleRows([{ startAt: '2026-11-03T00:00', endAt: '2026-11-03T23:00', prewarm: false }]));
    await store.getState().rpSaveSchedule();
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/courses/c1/runpod/schedule', body: { schedule: [{ startAt: '2026-11-03T00:00', endAt: '2026-11-03T23:00', prewarm: false }] } });
    expect(store.getState().rpSchedule).toMatchObject({ err: '예약 한 칸은 12시간까지예요', dirty: true });
  });
});

describe('학습 화면 실습 칸', () => {
  const pod = (p: Partial<NonNullable<RpMineDto['pod']>> = {}) => ({ id: 'r1', status: 'running' as const, url: 'https://p1-8888.proxy.runpod.net', image: CPU, gpuType: null, cloudType: 'SECURE' as const, startedAt: 1, ready: true, ...p });

  test('시작 전 → 시작 알림 → 열기(만드는 중) → 켜는 중(ready 아님) → iframe → 꺼지면 "실습이 꺼졌어요" + 다시 열기', async () => {
    let mine: RpMineDto = { pod: null, canOpen: false, persistence: 'none' };
    reply = (m, url) => {
      if (url.endsWith('/me')) return Response.json(mine);
      if (url.endsWith('/open') && m === 'POST') return Response.json({ pod: { ...pod({ status: 'creating', url: null }), delivery: { shared: 'uploading', pyproject: 'none' } } });
      return Response.json({}, { status: 404 });
    };
    const store = make('student');
    const pane = () => render(store, createElement(IdePane, { style: {} }));
    await store.getState().rpLoadMine();
    expect(pane()).toContain('강사가 아직 실습을 시작하지 않았어요');
    expect(pane()).toContain(RP_NO_PERSISTENCE_WARN);
    mine = { ...mine, canOpen: true };
    store.getState().applyRunpodStarted({ courseId: 'c1', started: true });
    await flush();
    expect(pane()).toContain('실습 열기');
    mine = { ...mine, pod: pod({ status: 'creating', url: null, ready: false }) };
    await store.getState().rpOpen();
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/courses/c1/runpod/open')).toBe(true);
    expect(store.getState().rpMine.materialsUploading).toBe(true);
    expect(pane()).toContain('실습 환경을 만드는 중이에요');
    expect(pane()).toContain('자료를 올리는 중이에요 — 잠시 뒤 다시 열면 받아요');
    mine = { ...mine, pod: pod({ ready: false }) };
    await store.getState().rpLoadMine();
    expect(pane()).toContain('실습 환경을 켜는 중이에요');
    expect(pane()).not.toContain('<iframe');
    mine = { ...mine, pod: pod() };
    await store.getState().rpLoadMine();
    const html = pane();
    expect(/<iframe[^>]*src="https:\/\/p1-8888.proxy.runpod.net"/.test(html)).toBe(true);
    expect(html).toContain('sandbox="allow-scripts allow-same-origin');
    // 학습자 화면에 비용·비밀 없음
    expect(html).not.toMatch(/\$\d|costPerHr|비용|token=|PASSWORD/);
    store.getState().applyRunpodMine({ courseId: 'c1', pod: null });
    expect(pane()).toContain('실습이 꺼졌어요');
    expect(pane()).toContain('다시 열기');
  });

  test('열기 실패는 서버 문구 그대로(예산·재고)', async () => {
    reply = (m, url) => (url.endsWith('/me') ? Response.json({ pod: null, canOpen: true, persistence: 's3' })
      : Response.json({ error: '과정 예산을 다 써서 새 실습 환경을 열 수 없어요. 강사에게 알려 주세요' }, { status: 409 }));
    const store = make('student');
    await store.getState().rpLoadMine();
    await store.getState().rpOpen();
    const html = render(store, createElement(IdePane, { style: {} }));
    expect(html).toContain('과정 예산을 다 써서 새 실습 환경을 열 수 없어요. 강사에게 알려 주세요');
    expect(html).not.toContain(RP_NO_PERSISTENCE_WARN);
  });

  test('소켓 runpod:mine 은 같은 파드면 준비됨을 지키고, 다른 과정 알림은 버린다', async () => {
    reply = () => Response.json({ pod: pod(), canOpen: true, persistence: 's3' });
    const store = make('student');
    await store.getState().rpLoadMine();
    store.getState().applyRunpodMine({ courseId: 'c1', pod: { ...pod(), ready: undefined } });
    expect(store.getState().rpMine.data?.pod?.ready).toBe(true);
    store.getState().applyRunpodMine({ courseId: 'other', pod: null });
    expect(store.getState().rpMine.data?.pod).not.toBeNull();
  });
});

describe('자리 대시보드', () => {
  const sp = (id: string, p: Partial<RpStaffPodDto> = {}): RpStaffPodDto => ({ id, userId: 'u' + id, userName: '학생' + id, status: 'running', image: CPU, gpuType: null, cloudType: 'SECURE', startedAt: 1, lastActivityAt: 1, costPerHr: 0.06, costUsd: 0.01, ...p });

  test('목록 → 소켓 갱신·빠짐·모두 시작 진행 → 모두 종료(확인 뒤 POST) → 알림 토스트', async () => {
    reply = (m, url) => {
      if (url.endsWith('/pods')) return Response.json({ pods: [sp('1')], spentUsd: 1.5, budgetUsd: 50, maxPods: 50, started: true, selfStart: false, startAll: null });
      if (url.endsWith('/stop-all')) return Response.json({ stopped: 2, pending: 0 });
      return Response.json({}, { status: 404 });
    };
    const store = make();
    const t = toasts(store);
    await store.getState().rpLoadPods();
    store.getState().applyRunpodUpdate({ courseId: 'c1', pod: sp('2', { status: 'creating' }) });
    store.getState().applyRunpodUpdate({ courseId: 'c1', pod: sp('2', { gpuType: 'NVIDIA A40', cloudType: 'COMMUNITY' }) });
    expect(store.getState().rpPods.data?.pods.map((p) => [p.id, p.status, p.gpuType])).toEqual([['1', 'running', null], ['2', 'running', 'NVIDIA A40']]);
    store.getState().applyRunpodUpdate({ courseId: 'c1', removed: '1', userId: 'u1' });
    expect(store.getState().rpPods.data?.pods.map((p) => p.id)).toEqual(['2']);
    store.getState().applyRunpodStartAll({ courseId: 'c1', running: true, total: 3, done: 1, startedAt: 1, results: [{ userId: 'u3', userName: '학생3', result: 'no_stock', message: '자리가 없어요' }] });
    expect(store.getState().rpPods.data?.startAll).toMatchObject({ total: 3, done: 1 });
    store.getState().rpStopAll();
    expect(store.getState().ask?.title).toBe('실습을 모두 종료할까요?');
    store.getState().askOk();
    await flush();
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/courses/c1/runpod/stop-all')).toBe(true);
    expect(t).toContain('실습 환경 2개를 껐어요');
    store.getState().applyRunpodAlert({ courseId: 'c1', kind: 'budget', spentUsd: 50.2, budgetUsd: 50 });
    expect(t.at(-1)).toBe('과정 예산을 넘어 새 실습 환경을 막았어요 (추정 $50.20 / $50.00)');
  });
});

describe('환경 변수 예약 이름 행', () => {
  test('안내를 보이고 오류로 막지 않으며, 저장할 때 그대로 두기(keep)로 돌려보낸다 · 값 보기에서도 받지 않는다', async () => {
    reply = (_m, url) => (url.includes('reveal') ? Response.json({ env: [{ name: 'PASSWORD', hasValue: true, value: 'x', reserved: true }, { name: 'API_URL', hasValue: true, value: 'https://a' }] })
      : Response.json({ env: [{ name: 'PASSWORD', hasValue: true, reserved: true }, { name: 'API_URL', hasValue: true }] }));
    const store = make('staff', { env: [{ name: 'PASSWORD', hasValue: true, reserved: true }, { name: 'API_URL', hasValue: true }] });
    const html = render(store, createElement(EnvSection));
    expect(html).toContain(ENV_RESERVED_NOTE);
    expect(html).not.toContain('시스템이 쓰는 이름이에요');
    const pw = store.getState().envRows.find((r) => r.k === 'PASSWORD')!;
    store.getState().envSetRow(pw.id, { v: 'new' });
    expect(store.getState().envRows.find((r) => r.k === 'PASSWORD')).toMatchObject({ v: '', keep: true, reserved: true });
    const api = store.getState().envRows.find((r) => r.k === 'API_URL')!;
    await store.getState().envToggleShow(api.id);
    expect(store.getState().envRows.find((r) => r.k === 'PASSWORD')).toMatchObject({ v: '', keep: true });
    store.getState().envSetRow(api.id, { v: 'https://b' });
    await store.getState().envSave();
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ env: [{ name: 'PASSWORD', keep: true }, { name: 'API_URL', value: 'https://b' }] });
    store.getState().envRevert();
    expect(store.getState().envRows.find((r) => r.k === 'PASSWORD')).toMatchObject({ keep: true, reserved: true });
  });
});

describe('리뷰 Task 5 1차', () => {
  const pod = (p: Record<string, unknown> = {}) => ({ id: 'r1', status: 'running' as const, url: 'https://p1-8888.proxy.runpod.net', image: CPU, gpuType: null, cloudType: 'SECURE' as const, startedAt: 1, ready: true, attempt: 0, ...p });

  test('실습 방식 알림(course:lab_backend): client → runpod 는 RunPod 칸으로 바꾸고 내 상태를 받는다, 다른 과정 알림은 버린다', async () => {
    reply = (_m, url) => (url.endsWith('/me') ? Response.json({ pod: null, canOpen: true, persistence: 's3', now: Date.now() }) : Response.json({}, { status: 404 }));
    const store = make('student', { labBackend: 'client' });
    store.getState().applyLabBackend({ courseId: 'other', labBackend: 'runpod' });
    expect(store.getState().labBackend).toBe('client');
    store.getState().applyLabBackend({ courseId: 'c1', labBackend: 'runpod' });
    expect(store.getState().labBackend).toBe('runpod');
    await flush();
    expect(calls.some((c) => c.url === '/api/courses/c1/runpod/me')).toBe(true);
    expect(render(store, createElement(IdePane, { style: {} }))).toContain('실습 환경을 열 수 있어요');
    store.getState().applyLabBackend({ courseId: 'c1', labBackend: 'client' });
    expect(store.getState().labBackend).toBe('client');
    expect(store.getState().rpMine.status).toBe('idle');
  });

  test('저장 본문: 첫 클라우드는 늘 SECURE, 볼륨이면 커뮤니티 넘어가기는 꺼짐으로', () => {
    const g = { ...rpWithImage(rpDraftOf(SETTINGS), GPU), gpuTypes: ['NVIDIA A40'], communityFallback: true };
    expect(rpSaveBody(g)).toMatchObject({ cloudType: 'SECURE', communityFallback: true });
    expect(rpSaveBody({ ...g, persistence: 'volume', volume: { dataCenterId: 'EU-RO-1', sizeGb: '10' } })).toMatchObject({ cloudType: 'SECURE', communityFallback: false });
  });

  test('S3 연결 시험은 화면의 저장하지 않은 칸으로(비밀 키 비우면 빼고)', async () => {
    reply = () => Response.json({ result: { ok: true } });
    const store = make();
    store.setState({ rp: { status: 'ready', saved: SETTINGS, draft: { ...rpDraftOf(SETTINGS), persistence: 's3', s3: { endpoint: 'https://e.example.com', bucket: 'bk', region: 'us-east-1', accessKeyId: 'AK', secretAccessKey: '', prefix: 'axlab' } }, err: '', saving: false } });
    await store.getState().rpTestS3();
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/courses/c1/runpod/s3-test', body: { s3: { endpoint: 'https://e.example.com', bucket: 'bk', region: 'us-east-1', accessKeyId: 'AK', prefix: 'axlab' } } });
    expect((calls[0].body as { s3: Record<string, string> }).s3).not.toHaveProperty('secretAccessKey');
    expect(store.getState().rpS3Test.status).toBe('ok');
    store.getState().rpSetDraft({ s3: { endpoint: 'https://f.example.com', bucket: 'bk', region: 'us-east-1', accessKeyId: 'AK', secretAccessKey: '', prefix: 'axlab' } });
    expect(store.getState().rpS3Test.status).toBe('idle');
  });

  test('내 파드 열기(강사 자리 표): staff 주소 라우트가 아니라 /me 의 주소 · 열기는 모두 시작과 따로', async () => {
    const opened: string[] = [];
    vi.stubGlobal('window', { open: () => ({ opener: 1, location: { set href(v: string) { opened.push(v); } }, close() {} }) });
    reply = (_m, url) => (url.endsWith('/me') ? Response.json({ pod: pod(), canOpen: true, persistence: 'none' }) : Response.json({ pod: pod({ url: 'https://other-8888.proxy.runpod.net' }) }));
    const store = make('staff', { chat: { selfId: 't1', canPostStaff: true, people: [], channels: [] } });
    await store.getState().rpOpenPod('t1');
    expect(calls.map((c) => c.url)).toEqual(['/api/courses/c1/runpod/me']);
    await store.getState().rpOpenPod('s1');
    expect(calls.at(-1)!.url).toBe('/api/courses/c1/runpod/seat/s1');
    expect(opened).toEqual(['https://p1-8888.proxy.runpod.net', 'https://other-8888.proxy.runpod.net']);
  });

  test('학습 화면: 다른 자리에서 다시 여는 중 · 준비되지 않아 꺼짐 안내 + 다시 열기 · 오래 걸림은 서버 시계·이미지 크기 기준', async () => {
    const t = Date.now();
    let mine: RpMineDto = { pod: pod({ ready: false, attempt: 1, startedAt: t - 60_000 }), canOpen: true, persistence: 'none', now: t };
    reply = () => Response.json(mine);
    const store = make('student');
    await store.getState().rpLoadMine();
    const html = render(store, createElement(IdePane, { style: {} }));
    expect(html).toContain('다른 자리에서 다시 여는 중이에요');
    mine = { pod: null, canOpen: true, persistence: 'none', notice: 'not_ready', now: t };
    await store.getState().rpLoadMine();
    const h2 = render(store, createElement(IdePane, { style: {} }));
    expect(h2).toContain('실습 환경이 준비되지 않았어요 — 다시 열어 주세요');
    expect(h2).toContain('다시 열기');
    // 서버 시계가 브라우저보다 10분 앞이면 그만큼 더한다
    mine = { pod: pod({ ready: false }), canOpen: true, persistence: 'none', now: t + 600_000 };
    await store.getState().rpLoadMine();
    expect(store.getState().rpMine.clockSkew).toBeGreaterThan(590_000);
  });
});

describe('최종 리뷰 — 남은 RunPod 자원이 늘 보이고 끌 수 있게', async () => {
  const SeatsView = (await import('@/components/course/seats/SeatsView')).default;
  const sp = (id: string): RpStaffPodDto => ({ id, userId: 'u' + id, userName: '학생' + id, status: 'running', image: CPU, gpuType: null, cloudType: 'SECURE', startedAt: 1, lastActivityAt: 1, costPerHr: 0.06, costUsd: 0.01 });
  const vol = (userId: string, member: boolean, inUse = false) => ({ userId, userName: '학생' + userId, member, dataCenterId: 'EU-RO-1', sizeGb: 10, createdAt: 1_790_000_000_000, inUse });
  const podsDto = (extra: Record<string, unknown> = {}) => ({ labBackend: 'client', pods: [], volumes: [], orphanVolumes: [], keyProblem: null, spentUsd: 0, budgetUsd: 50, maxPods: 50, started: false, selfStart: false, startAll: null, ...extra });

  test('교육생 PC 방식: 남은 파드·볼륨이 있을 때만 띠(요약 · 모두 정지 · 실습 볼륨 — 과정에서 빠진 교육생 표시), 키 문제 띠', () => {
    const store = make('staff', { labBackend: 'client', initialTab: 'seats' });
    store.setState({ rpPods: { status: 'ready', busy: false, data: podsDto() as never } });
    expect(render(store, createElement(SeatsView))).not.toContain('남은 RunPod 자원');
    store.setState({ rpPods: { status: 'ready', busy: false, data: podsDto({ pods: [sp('1')], volumes: [vol('a', false), vol('b', true, true)], keyProblem: 'unreadable' }) as never } });
    const html = render(store, createElement(SeatsView));
    expect(html).toContain('켜진 실습 환경 <!-- -->1<!-- -->개 · 볼륨 <!-- -->2<!-- -->개');
    expect(html).toContain('>모두 정지</button>');
    expect(html).toContain('실습 볼륨');
    expect(html).toContain('과정에서 빠진 교육생');
    expect(html).toContain('저장된 RunPod 관리 키를 읽을 수 없어');
    // 볼륨만 남아도 띠(모두 정지 버튼은 없음)
    store.setState({ rpPods: { status: 'ready', busy: false, data: podsDto({ orphanVolumes: [{ volumeId: 'v9', name: 'axlab-x-vol-1', dataCenterId: 'EU-RO-1', sizeGb: 5, courseId: 'c1', courseName: '과정', userId: null, userName: null, firstSeenAt: 1, lastSeenAt: 1 }] }) as never } });
    const only = render(store, createElement(SeatsView));
    expect(only).toContain('기록에 없는 볼륨');
    expect(only).not.toContain('>모두 정지</button>');
  });

  test('RunPod 방식 대시보드에도 실습 볼륨(보존 방식과 상관없이) · 한 명 지우기·기록 없는 볼륨 지우기는 확인 뒤 DELETE', async () => {
    reply = (m, url) => {
      if (url.endsWith('/pods')) return Response.json(podsDto({ labBackend: 'runpod', volumes: [vol('a', false)] }));
      if (m === 'DELETE' && url.endsWith('/volumes')) return Response.json({ results: [{ userId: 'a', result: 'deleted' }], deleted: true });
      return Response.json({}, { status: 404 });
    };
    const store = make('staff', { initialTab: 'seats' });
    const t = toasts(store);
    await store.getState().rpLoadPods();
    expect(render(store, createElement(SeatsView))).toContain('과정에서 빠진 교육생');
    store.getState().rpDeleteVolume('a');
    expect(store.getState().ask?.title).toBe('학생a 님의 네트워크 볼륨을 지울까요?');
    store.getState().askOk();
    await flush();
    expect(calls.find((c) => c.method === 'DELETE')?.body).toEqual({ userId: 'a' });
    expect(t).toContain('학생a 님의 볼륨을 지웠어요');
    store.getState().rpDeleteOrphanVolume('v9');
    store.getState().askOk();
    await flush();
    expect(calls.filter((c) => c.method === 'DELETE').at(-1)?.body).toEqual({ volumeId: 'v9' });
  });

  test('교육생 PC 로 바꿀 때 켜진 파드가 있으면 묻는다 — 취소면 바꾸지 않고, 확인이면 바꾸고 모두 정지', async () => {
    reply = (m, url) => {
      if (url.endsWith('/pods')) return Response.json(podsDto({ labBackend: 'runpod', pods: [sp('1'), sp('2')] }));
      if (m === 'PATCH') return Response.json({ labBackend: 'client' });
      if (url.endsWith('/stop-all')) return Response.json({ stopped: 2, pending: 0 });
      return Response.json({}, { status: 404 });
    };
    const store = make('staff', { labBackend: 'runpod' });
    const t = toasts(store);
    await store.getState().rpSetBackend('client');
    expect(store.getState().ask?.title).toBe('교육생 PC 로 바꿀까요?');
    expect(store.getState().ask?.text).toContain('켜진 RunPod 실습 환경 2개');
    store.getState().askCancel();
    await flush();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect(store.getState().labBackend).toBe('runpod');
    await store.getState().rpSetBackend('client');
    store.getState().askOk();
    await flush();
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.method + ' ' + c.url.replace('/api/courses/c1/runpod', ''))).toEqual(['PATCH /settings', 'POST /stop-all']);
    expect(store.getState().labBackend).toBe('client');
    expect(t).toContain('실습 방식을 교육생 PC 로 바꾸고 RunPod 실습 환경 2개를 껐어요');
  });

  test('알림 문구: 키 문제·정지 실패(키 까닭)·남은 볼륨', async () => {
    const { rpAlertText } = await import('@/lib/course/runpod-view');
    expect(rpAlertText({ courseId: 'c1', kind: 'key_problem', problem: 'missing' }, () => '')).toContain('RunPod 관리 키가 없어 켜진 실습 환경을 끌 수 없어요');
    expect(rpAlertText({ courseId: 'c1', kind: 'stop_failed', userId: 'u1', keyProblem: 'unreadable' }, () => '김')).toBe('김 님의 실습 환경을 끄지 못해 다시 시도하고 있어요 — RunPod 관리 키를 다시 저장해 주세요');
    expect(rpAlertText({ courseId: 'c1', kind: 'volume_orphan', count: 3 }, () => '')).toContain('(3개)');
  });
});
