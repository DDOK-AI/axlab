// 과정 화면 스토어 · RunPod 실습(spec "화면").
// - 과정 설정 "실습 환경"(강사 저장 · 보조강사 읽기): GET·PUT …/runpod/settings, 방식 PATCH, GPU·데이터센터 목록, S3 연결 시험,
//   pyproject 올리기·지우기, 예약 실습 시간 PUT …/runpod/schedule, 교육생 볼륨 지우기, 자료 전달 방식 GET …/runpod/delivery.
// - 학습 화면 실습 칸(본인): GET …/runpod/me(주소·준비됨 — 비용 없음) → "실습 열기" POST …/open → 켜는 중 → iframe. 소켓 runpod:mine·runpod:started.
// - 자리 대시보드(강사·보조강사): GET …/runpod/pods(교육생별 상태·GPU·추정 비용·누적/예산) + 소켓 runpod:update·runpod:start_all·runpod:alert,
//   실습 시작 · 모두 시작(진행) · 모두 종료 · 한 사람 정지 · 새 탭에서 열기(GET …/runpod/seat/<userId>, 감사 lab.staff_open).
import { api } from '@/lib/api';
import { labBackendFor } from '@/lib/lab';
import type { CourseActions, CourseState } from '../store';
import {
  rpAlertText, rpDraftOf, rpSaveBody, rpScheduleEntries, rpScheduleRows,
  type RpCoursePodsDto, type RpDataCenterDto, type RpDeliveryDto, type RpDraft, type RpGpuTypeDto, type RpMineDto, type RpPodDto,
  type RpPyprojectDto, type RpScheduleRow, type RpSettingsDto, type RpStartAllDto,
} from '../runpod-view';
import type { LoadStatus } from './audit';
import { apiAction, busyGuard, toArr, type StoreCtx } from './ctx';

export interface RpSettingsState {
  status: LoadStatus;
  saved: RpSettingsDto | null;
  draft: RpDraft | null;
  /** 서버가 거절한 까닭(저장 버튼 옆에 그대로) */
  err: string;
  saving: boolean;
}
export interface RpMineState {
  status: LoadStatus;
  data: RpMineDto | null;
  opening: boolean;
  /** 열기 실패 문구(서버 문구 그대로) */
  err: string;
  /** 이 화면에서 켜진 것을 본 적 있음 — 꺼지면 "실습이 꺼졌어요" + 다시 열기 */
  wasRunning: boolean;
  /** 열기 응답: 실습 자료를 아직 S3 에 올리는 중이라 이번 파드는 자료 없이 열렸다 */
  materialsUploading: boolean;
  /** 서버 시각 - 이 브라우저 시각(ms) — "오래 걸림"을 서버 시계로 */
  clockSkew: number;
}

export type RunpodStateKeys = 'rp' | 'rpOptions' | 'rpDelivery' | 'rpPyproject' | 'rpS3Test' | 'rpSchedule' | 'rpMine' | 'rpPods';

export function runpodState(): Pick<CourseState, RunpodStateKeys> {
  return {
    rp: { status: 'idle', saved: null, draft: null, err: '', saving: false },
    rpOptions: { gpuTypes: null, datacenters: null, gpuErr: '', dcErr: '' },
    rpDelivery: null,
    rpPyproject: null,
    rpS3Test: { status: 'idle', message: '' },
    rpSchedule: { rows: [], err: '', saving: false, dirty: false },
    rpMine: { status: 'idle', data: null, opening: false, err: '', wasRunning: false, materialsUploading: false, clockSkew: 0 },
    rpPods: { status: 'idle', data: null, busy: false },
  };
}

export type RunpodActions = Pick<
  CourseActions,
  | 'rpLoadSettings' | 'rpSetDraft' | 'rpRevert' | 'rpSave' | 'rpSetBackend' | 'rpLoadOptions' | 'rpTestS3' | 'rpUploadPyproject' | 'rpClearPyproject'
  | 'rpSetSchedule' | 'rpSaveSchedule' | 'rpDeleteVolumes' | 'rpDeleteVolume' | 'rpDeleteOrphanVolume'
  | 'rpLoadMine' | 'rpOpen' | 'rpStopMine'
  | 'rpLoadPods' | 'rpStartLab' | 'rpStartAll' | 'rpStopAll' | 'rpStopPod' | 'rpOpenPod'
  | 'applyRunpodUpdate' | 'applyRunpodMine' | 'applyRunpodStarted' | 'applyRunpodStartAll' | 'applyRunpodAlert' | 'applyLabBackend'
>;

type Fail = { status: number; data?: { error?: string } | null };
const korean = (r: Fail) => {
  const e = r.data?.error ?? '';
  return /[가-힣]/.test(e) ? e : '';
};
/** 서버가 한국어로 준 안내는 그대로, 아니면 권한·연결·기본 문구 */
const errText = (fallback: string) => (r: Fail) =>
  korean(r) || (r.status === 403 ? '권한이 없어요' : r.status === 0 ? '서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요' : fallback);

// 새 탭 열기(staff 파드 열기) — 팝업 차단을 피해 먼저 빈 창을 열고 주소를 받으면 옮긴다
type WinLike = { opener: unknown; location: { href: string }; close(): void };

export function runpodActions(ctx: StoreCtx): RunpodActions {
  const { set, get, courseUrl, opts, props } = ctx;
  const rpUrl = courseUrl + '/runpod';
  const call = (fallback: string) => apiAction(ctx, errText(fallback));
  const saveGuard = busyGuard();
  const podsGuard = busyGuard();
  // 새 탭 열기는 모두 시작·종료와 따로(그 요청이 걸려 있어도 열 수 있게)
  const podOpenGuard = busyGuard();
  const openGuard = busyGuard();
  const isStaff = props.viewerRole === 'staff';
  let mineReq = 0;

  const setRp = (p: Partial<RpSettingsState>) => set({ rp: { ...get().rp, ...p } });
  const setMine = (p: Partial<RpMineState>) => set({ rpMine: { ...get().rpMine, ...p } });
  const setPodsData = (fn: (d: RpCoursePodsDto) => RpCoursePodsDto) => {
    const cur = get().rpPods;
    if (cur.data) set({ rpPods: { ...cur, data: fn(cur.data) } });
  };
  const loadDelivery = async () => {
    const r = await api<{ delivery?: RpDeliveryDto }>('GET', rpUrl + '/delivery');
    if (r.ok && r.data?.delivery) set({ rpDelivery: r.data.delivery });
  };
  const applySaved = (s: RpSettingsDto) => setRp({ status: 'ready', saved: s, draft: rpDraftOf(s), err: '' });
  /** 켜진 파드를 본 적 있으면 기억(꺼지면 다시 열기 안내) */
  const mineData = (data: RpMineDto): Partial<RpMineState> => ({ data, wasRunning: get().rpMine.wasRunning || data.pod?.status === 'running' });

  return {
    // ── 과정 설정 ──
    rpLoadSettings: async () => {
      if (get().rp.status === 'loading') return;
      setRp({ status: 'loading' });
      const [s, p] = await Promise.all([
        api<{ settings?: RpSettingsDto }>('GET', rpUrl + '/settings'),
        api<{ pyproject?: RpPyprojectDto }>('GET', rpUrl + '/pyproject'),
        loadDelivery(),
      ]);
      if (!s.ok || !s.data?.settings) {
        setRp({ status: 'error' });
        return;
      }
      applySaved(s.data.settings);
      set({ rpSchedule: { rows: rpScheduleRows(s.data.settings.schedule), err: '', saving: false, dirty: false } });
      if (p.ok && p.data?.pyproject) set({ rpPyproject: p.data.pyproject });
    },
    rpSetDraft: (p) => {
      const d = get().rp.draft;
      if (d) setRp({ draft: { ...d, ...p }, err: '' });
      // S3 칸이 바뀌면 앞 시험 결과는 맞지 않는다
      if (p.s3 || p.persistence) set({ rpS3Test: { status: 'idle', message: '' } });
    },
    rpRevert: () => {
      const s = get().rp.saved;
      if (s) setRp({ draft: rpDraftOf(s), err: '' });
    },
    rpSave: () => saveGuard(async () => {
      const d = get().rp.draft;
      if (!d) return;
      setRp({ saving: true, err: '' });
      const r = await api<{ settings?: RpSettingsDto; error?: string }>('PUT', rpUrl + '/settings', rpSaveBody(d));
      setRp({ saving: false });
      if (!r.ok || !r.data?.settings) {
        const msg = errText('RunPod 실습 설정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요')(r);
        setRp({ err: msg });
        get().showToast(msg);
        return;
      }
      applySaved(r.data.settings);
      set({ rpS3Test: { status: 'idle', message: '' } });
      get().showToast('RunPod 실습 설정을 저장했어요');
      void loadDelivery();
    }),
    // 실습 방식(교육생 PC / RunPod) — 고르는 즉시 적용. 교육생 PC 로 바꿀 때 켜진 RunPod 파드가 있으면 묻고 함께 모두 정지(취소하면 바꾸지 않는다).
    rpSetBackend: async (b) => {
      const apply = async (stopAll: boolean) => {
        const r = await call('실습 방식을 바꾸지 못했어요. 잠시 후 다시 시도해 주세요')<{ labBackend?: 'client' | 'runpod' }, 'client' | 'runpod'>('PATCH', rpUrl + '/settings', { labBackend: b }, (d) => d.labBackend);
        if (!r) return;
        get().applyLabBackend({ courseId: opts.courseId || '', labBackend: r });
        if (!stopAll) return void get().showToast('실습 방식을 ' + (r === 'runpod' ? 'RunPod 으로' : '교육생 PC 로') + ' 바꿨어요');
        const s = await call('남은 RunPod 실습 환경을 끄지 못했어요. 자리 탭에서 "모두 정지"를 눌러 주세요')<{ stopped?: number; pending?: number }, { stopped: number; pending: number }>('POST', rpUrl + '/stop-all', undefined, (d) => (typeof d.stopped === 'number' ? { stopped: d.stopped, pending: d.pending ?? 0 } : null));
        if (s) get().showToast('실습 방식을 교육생 PC 로 바꾸고 RunPod 실습 환경 ' + s.stopped + '개를 껐어요' + (s.pending ? ' · ' + s.pending + '개는 RunPod 확인을 기다리며 다시 시도해요' : ''));
        void get().rpLoadPods();
      };
      if (b === 'client') {
        const p = await api<RpCoursePodsDto>('GET', rpUrl + '/pods');
        const n = p.ok ? (p.data?.pods?.length ?? 0) : 0;
        if (n) {
          get().askThen({
            title: '교육생 PC 로 바꿀까요?',
            text: '켜진 RunPod 실습 환경 ' + n + '개가 있어요. 바꾸면서 모두 꺼요 — 작업 보존이 없는 과정은 만든 파일이 사라져요. 볼륨은 그대로 남아 자리 탭 "실습 볼륨"에서 지울 수 있어요.',
            okLabel: '바꾸고 모두 정지',
            danger: true,
            run: () => void apply(true),
          });
          return;
        }
      }
      await apply(false);
    },
    rpLoadOptions: async (kind) => {
      const o = get().rpOptions;
      if (kind === 'gpu' ? o.gpuTypes : o.datacenters) return;
      const r = await api<{ gpuTypes?: RpGpuTypeDto[]; datacenters?: RpDataCenterDto[]; error?: string }>('GET', rpUrl + (kind === 'gpu' ? '/gpu-types' : '/datacenters'));
      const msg = r.ok ? '' : errText('RunPod 목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요')(r);
      if (kind === 'gpu') set({ rpOptions: { ...get().rpOptions, gpuTypes: r.data?.gpuTypes ?? null, gpuErr: msg } });
      else set({ rpOptions: { ...get().rpOptions, datacenters: r.data?.datacenters ?? null, dcErr: msg } });
    },
    // 화면의 S3 칸(저장 전 값 — 비밀 키를 비우면 저장된 비밀 키)으로 시험(작은 객체 PUT → GET → DELETE)
    rpTestS3: async () => {
      set({ rpS3Test: { status: 'testing', message: '' } });
      const d = get().rp.draft;
      const s3 = d ? (rpSaveBody({ ...d, persistence: 's3' }).s3 as Record<string, string>) : undefined;
      const r = await api<{ result?: { ok: boolean; step?: string; code?: string; message?: string }; error?: string }>('POST', rpUrl + '/s3-test', s3 ? { s3 } : {});
      const res = r.data?.result;
      if (r.ok && res?.ok) return void set({ rpS3Test: { status: 'ok', message: 'S3 에 올리고 받고 지우기까지 됐어요' } });
      const step = res?.step === 'put' ? '올리기' : res?.step === 'get' ? '받기' : res?.step === 'delete' ? '지우기' : '';
      const message = res ? (res.code === 'unreachable' ? (res.message || 'S3 저장소에 연결하지 못했어요') : (step ? step + ' 단계에서 ' : '') + '저장소가 거절했어요 (' + (res.code ?? '오류') + ')')
        : errText('S3 연결 시험을 하지 못했어요. 잠시 후 다시 시도해 주세요')(r);
      set({ rpS3Test: { status: 'fail', message } });
    },
    // pyproject.toml(+ 선택 uv.lock)을 골라 올린다 — 파일 이름으로 가른다
    rpUploadPyproject: async (list) => {
      const files = toArr(list);
      const py = files.find((f) => f.name.endsWith('.toml'));
      const lock = files.find((f) => f.name.endsWith('.lock'));
      if (!py) return void get().showToast(lock ? 'uv.lock 은 pyproject.toml 과 함께 골라 주세요' : 'pyproject.toml 파일을 골라 주세요');
      const body: Record<string, string> = { pyproject: await py.text() };
      if (lock) body.uvLock = await lock.text();
      const info = await call('pyproject.toml 을 올리지 못했어요. 잠시 후 다시 시도해 주세요')<{ pyproject?: RpPyprojectDto }, RpPyprojectDto>('PUT', rpUrl + '/pyproject', body, (d) => d.pyproject);
      if (!info) return;
      set({ rpPyproject: info });
      get().showToast(lock ? 'pyproject.toml 과 uv.lock 을 올렸어요' : 'pyproject.toml 을 올렸어요');
      void loadDelivery();
    },
    rpClearPyproject: () => get().askThen({
      title: '올린 pyproject.toml 을 지울까요?',
      text: '지우면 실습 패키지 묶음으로 만든 pyproject 를 보내요. 이미 켜진 실습 환경은 그대로예요.',
      run: async () => {
        const info = await call('pyproject.toml 을 지우지 못했어요. 잠시 후 다시 시도해 주세요')<{ pyproject?: RpPyprojectDto }, RpPyprojectDto>('DELETE', rpUrl + '/pyproject', undefined, (d) => d.pyproject);
        if (!info) return;
        set({ rpPyproject: info });
        get().showToast('올린 pyproject.toml 을 지웠어요');
        void loadDelivery();
      },
    }),
    rpSetSchedule: (rows: RpScheduleRow[]) => set({ rpSchedule: { ...get().rpSchedule, rows, err: '', dirty: true } }),
    rpSaveSchedule: () => saveGuard(async () => {
      set({ rpSchedule: { ...get().rpSchedule, saving: true, err: '' } });
      const r = await api<{ schedule?: RpSettingsDto['schedule']; error?: string }>('PUT', rpUrl + '/schedule', { schedule: rpScheduleEntries(get().rpSchedule.rows) });
      if (!r.ok || !r.data?.schedule) {
        const msg = errText('예약을 저장하지 못했어요. 잠시 후 다시 시도해 주세요')(r);
        set({ rpSchedule: { ...get().rpSchedule, saving: false, err: msg } });
        return;
      }
      const saved = get().rp.saved;
      if (saved) setRp({ saved: { ...saved, schedule: r.data.schedule } });
      set({ rpSchedule: { rows: rpScheduleRows(r.data.schedule), err: '', saving: false, dirty: false } });
      get().showToast(r.data.schedule.length ? '예약 실습 시간을 저장했어요' : '예약 실습 시간을 모두 지웠어요');
    }),
    rpDeleteVolumes: () => get().askThen({
      title: '교육생 네트워크 볼륨을 모두 지울까요?',
      text: '볼륨에 보관된 교육생 작업이 모두 사라져요. 켜진 실습 환경이 있는 교육생의 볼륨은 건너뛰어요.',
      okLabel: '지우기',
      danger: true,
      run: async () => {
        const r = await call('볼륨을 지우지 못했어요. 잠시 후 다시 시도해 주세요')<{ results?: { result: string }[] }, { result: string }[]>('DELETE', rpUrl + '/volumes', { all: true }, (d) => d.results);
        if (!r) return;
        const n = (k: string) => r.filter((x) => x.result === k).length;
        get().showToast(!r.length ? '지울 볼륨이 없어요' : '볼륨 ' + n('deleted') + '개를 지웠어요' + (n('in_use') ? ' · 켜진 실습 환경 ' + n('in_use') + '개는 건너뛰었어요' : '') + (n('too_new') ? ' · ' + n('too_new') + '개는 만든 지 5분이 지나야 지울 수 있어요' : '') + (n('failed') ? ' · ' + n('failed') + '개는 지우지 못했어요' : ''));
        void get().rpLoadPods();
      },
    }),
    rpDeleteVolume: (userId) => {
      const v = get().rpPods.data?.volumes?.find((x) => x.userId === userId);
      const name = v?.userName || '교육생';
      get().askThen({
        title: name + ' 님의 네트워크 볼륨을 지울까요?',
        text: '볼륨에 보관된 작업이 사라져요. 되돌릴 수 없어요.',
        okLabel: '지우기',
        danger: true,
        run: async () => {
          const r = await call('볼륨을 지우지 못했어요. 잠시 후 다시 시도해 주세요')<{ results?: { result: string }[] }, { result: string }[]>('DELETE', rpUrl + '/volumes', { userId }, (d) => d.results);
          if (!r) return;
          const res = r[0]?.result;
          get().showToast(res === 'deleted' ? name + ' 님의 볼륨을 지웠어요' : res === 'in_use' ? '켜진 실습 환경이 있어 지우지 않았어요. 먼저 꺼 주세요' : res === 'too_new' ? '방금 만든 볼륨은 5분이 지나야 지울 수 있어요' : res === 'failed' ? '볼륨을 지우지 못했어요. 잠시 후 다시 시도해 주세요' : '지울 볼륨이 없어요');
          await get().rpLoadPods();
        },
      });
    },
    rpDeleteOrphanVolume: (volumeId) => get().askThen({
      title: '기록에 없는 볼륨을 지울까요?',
      text: 'AXLAB 기록에는 없지만 RunPod 에 남아 저장 비용이 나오는 볼륨이에요. 안의 데이터가 사라지고 되돌릴 수 없어요.',
      okLabel: '지우기',
      danger: true,
      run: async () => {
        const ok = await call('볼륨을 지우지 못했어요. 잠시 후 다시 시도해 주세요')<{ deleted?: boolean }, boolean>('DELETE', rpUrl + '/volumes', { volumeId }, (d) => d.deleted);
        if (!ok) return;
        get().showToast('기록에 없는 볼륨을 지웠어요');
        await get().rpLoadPods();
      },
    }),

    // ── 학습 화면 실습 칸 ──
    rpLoadMine: async () => {
      const my = ++mineReq;
      if (get().rpMine.status === 'idle') setMine({ status: 'loading' });
      const r = await api<RpMineDto>('GET', rpUrl + '/me');
      if (my !== mineReq) return;
      if (r.ok && r.data) setMine({ status: 'ready', ...mineData(r.data), ...(typeof r.data.now === 'number' ? { clockSkew: r.data.now - Date.now() } : {}) });
      else if (!get().rpMine.data) setMine({ status: 'error' });
    },
    rpOpen: () => openGuard(async () => {
      setMine({ opening: true, err: '', materialsUploading: false });
      const r = await api<{ pod?: RpPodDto; error?: string }>('POST', rpUrl + '/open');
      mineReq++; // 열기 전 물어 둔 상태(파드 없음)가 늦게 와 덮지 않게
      const cur = get().rpMine.data;
      if (r.ok && r.data?.pod) {
        const pod = r.data.pod;
        setMine({ opening: false, materialsUploading: pod.delivery?.shared === 'uploading', ...(cur ? mineData({ ...cur, pod: { ...pod, ready: false } }) : {}) });
      } else setMine({ opening: false, err: errText('실습 환경을 열지 못했어요. 잠시 후 다시 시도해 주세요')(r) });
      await get().rpLoadMine();
    }),
    rpStopMine: () => {
      const none = get().rpMine.data?.persistence === 'none';
      get().askThen({
        title: '실습 환경을 끌까요?',
        text: none ? '이 과정은 작업을 보존하지 않아요. 끄면 만든 파일이 모두 사라져요.' : '끄기 전에 작업을 저장해 두고, 다시 열면 이어서 쓸 수 있어요.',
        okLabel: '끄기',
        danger: none,
        run: async () => {
          const ok = await call('실습 환경을 끄지 못했어요. 잠시 후 다시 시도해 주세요')<{ status?: string }, string>('POST', rpUrl + '/stop', {}, (d) => d.status);
          if (ok) await get().rpLoadMine();
        },
      });
    },

    // ── 자리 대시보드 ──
    rpLoadPods: async () => {
      if (get().rpPods.status === 'idle') set({ rpPods: { ...get().rpPods, status: 'loading' } });
      const r = await api<RpCoursePodsDto>('GET', rpUrl + '/pods');
      if (r.ok && r.data) set({ rpPods: { ...get().rpPods, status: 'ready', data: r.data } });
      else if (!get().rpPods.data) set({ rpPods: { ...get().rpPods, status: 'error' } });
    },
    rpStartLab: () => podsGuard(async () => {
      const ok = await call('실습을 시작하지 못했어요. 잠시 후 다시 시도해 주세요')<{ started?: boolean }, boolean>('POST', rpUrl + '/start', undefined, (d) => d.started);
      if (!ok) return;
      setPodsData((d) => ({ ...d, started: true }));
      get().showToast('실습을 시작했어요. 교육생이 각자 실습 환경을 열 수 있어요');
    }),
    rpStartAll: () => {
      const learners = get().csStudents.length;
      get().askThen({
        title: '교육생 실습 환경을 모두 열까요?',
        text: '교육생' + (learners ? ' ' + learners + '명' : '') + ' 모두의 실습 환경을 지금 만들어요(4개씩). 켜져 있는 동안 비용이 나와요.',
        okLabel: '모두 시작',
        run: () => podsGuard(async () => {
          const p = await call('모두 시작하지 못했어요. 잠시 후 다시 시도해 주세요')<{ startAll?: RpStartAllDto }, RpStartAllDto>('POST', rpUrl + '/start-all', undefined, (d) => d.startAll);
          if (!p) return;
          setPodsData((d) => ({ ...d, started: true, startAll: p }));
        }),
      });
    },
    rpStopAll: () => {
      const n = get().rpPods.data?.pods.length ?? 0;
      get().askThen({
        title: '실습을 모두 종료할까요?',
        text: (n ? '켜진 실습 환경 ' + n + '개를 모두 꺼요. ' : '') + '교육생은 강사가 다시 시작할 때까지 실습 환경을 열 수 없어요. 작업 보존이 없는 과정은 만든 파일이 사라져요.',
        okLabel: '모두 종료',
        danger: true,
        run: () => podsGuard(async () => {
          const r = await call('모두 종료하지 못했어요. 잠시 후 다시 시도해 주세요')<{ stopped?: number; pending?: number }, { stopped: number; pending: number }>('POST', rpUrl + '/stop-all', undefined, (d) => (typeof d.stopped === 'number' ? { stopped: d.stopped, pending: d.pending ?? 0 } : null));
          if (!r) return;
          setPodsData((d) => ({ ...d, started: false }));
          get().showToast(r.stopped + r.pending === 0 ? '실습을 종료했어요' : '실습 환경 ' + r.stopped + '개를 껐어요' + (r.pending ? ' · ' + r.pending + '개는 RunPod 확인을 기다리며 다시 시도해요' : ''));
          await get().rpLoadPods();
        }),
      });
    },
    rpStopPod: (userId) => {
      const name = get().rpPods.data?.pods.find((p) => p.userId === userId)?.userName || '교육생';
      get().askThen({
        title: name + ' 님의 실습 환경을 끌까요?',
        text: '작업 보존이 없는 과정은 만든 파일이 사라져요. 교육생은 다시 열 수 있어요(실습이 시작돼 있으면).',
        okLabel: '끄기',
        danger: true,
        run: async () => {
          const r = await call('실습 환경을 끄지 못했어요. 잠시 후 다시 시도해 주세요')<{ status?: string }, string>('POST', rpUrl + '/stop', { userId }, (d) => d.status);
          if (!r) return;
          get().showToast(r === 'stopping' ? name + ' 님의 실습 환경을 끄는 중이에요' : name + ' 님의 실습 환경을 껐어요');
          await get().rpLoadPods();
        },
      });
    },
    // 교육생 실습 환경을 새 탭에서(감사 lab.staff_open — 교육생 "내 실습 칸을 연 기록"에 남는다)
    rpOpenPod: (userId) => podOpenGuard(async () => {
      const w = (typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null) as WinLike | null;
      if (w) w.opener = null;
      // 내 파드(강사가 준비용으로 연 것)는 staff 주소 라우트가 막는다(남의 파드 전용) — 내 상태(/me)의 주소로
      const self = !!get().chatSelfId && userId === get().chatSelfId;
      const pod = self
        ? await call('실습 환경을 열지 못했어요. 잠시 후 다시 시도해 주세요')<RpMineDto, RpPodDto>('GET', rpUrl + '/me', undefined, (d) => d.pod)
        : await call('실습 환경을 열지 못했어요. 잠시 후 다시 시도해 주세요')<{ pod?: RpPodDto }, RpPodDto>('GET', rpUrl + '/seat/' + encodeURIComponent(userId), undefined, (d) => d.pod);
      if (!pod?.url) return void w?.close();
      if (!pod.ready) get().showToast('아직 켜지는 중일 수 있어요. 빈 화면이면 잠시 뒤 새로 고쳐 주세요');
      if (w) w.location.href = pod.url;
      else window.open(pod.url, '_blank', 'noopener');
    }),

    // ── 소켓 ──
    applyRunpodUpdate: (u) => {
      if (u.courseId !== opts.courseId) return;
      setPodsData((d) => {
        if ('removed' in u) return { ...d, pods: d.pods.filter((p) => p.id !== u.removed) };
        const i = d.pods.findIndex((p) => p.id === u.pod.id);
        const pods = d.pods.slice();
        if (i < 0) pods.push(u.pod);
        else pods[i] = u.pod;
        return { ...d, pods };
      });
    },
    applyRunpodMine: (e) => {
      if (e.courseId !== opts.courseId || get().labBackend !== 'runpod') return;
      const cur = get().rpMine.data;
      if (!cur) return void get().rpLoadMine();
      const prev = cur.pod;
      // 소켓 파드에는 준비됨이 없다 — 같은 파드면 앞서 안 값을 두고, 켜졌으면 /me 로 확인한다
      const pod = e.pod ? { ...e.pod, ready: prev?.id === e.pod.id ? prev.ready : false } : null;
      setMine(mineData({ ...cur, pod }));
      // 켜졌으면 준비됨을, 꺼졌으면 까닭(준비되지 않아 꺼짐 등)을 /me 로 확인한다
      if ((pod?.status === 'running' && !pod.ready) || !pod) void get().rpLoadMine();
    },
    applyRunpodStarted: (e) => {
      if (e.courseId !== opts.courseId) return;
      // 시작 알림이 오면 이 과정은 RunPod 과정이다(방식을 바꾼 뒤 화면을 새로 고치지 않은 교육생도)
      if (e.started && get().labBackend !== 'runpod') set({ labBackend: 'runpod' });
      setPodsData((d) => ({ ...d, started: e.started }));
      if (!isStaff || get().rpMine.status !== 'idle') void get().rpLoadMine();
    },
    applyRunpodStartAll: (p) => {
      if (p.courseId !== opts.courseId) return;
      const { courseId: _c, ...progress } = p;
      void _c;
      setPodsData((d) => ({ ...d, startAll: progress }));
    },
    // 실습 방식이 바뀜(소켓 course:lab_backend · course:join 응답 · 내가 바꿈) — 새로 고침 없이 실습 칸을 바꾼다
    applyLabBackend: (e) => {
      if (e.courseId !== opts.courseId) return;
      const next = e.labBackend === 'runpod' ? 'runpod' : labBackendFor(props.labUrls ?? {});
      const saved = get().rp.saved;
      if (saved && saved.labBackend !== e.labBackend) setRp({ saved: { ...saved, labBackend: e.labBackend } });
      if (get().labBackend === next) return;
      set({ labBackend: next, rpMine: runpodState().rpMine });
      if (next === 'runpod') void get().rpLoadMine();
      else void get().loadMyLab();
    },
    applyRunpodAlert: (a) => {
      if (a.courseId !== opts.courseId) return;
      const names = new Map((get().rpPods.data?.pods ?? []).map((p) => [p.userId, p.userName]));
      get().showToast(rpAlertText(a, (id) => names.get(id) ?? ''));
      if (a.kind === 'schedule' || a.kind === 'budget' || a.kind === 'key_problem' || a.kind === 'volume_orphan' || a.kind === 'stop_failed') void get().rpLoadPods();
    },
  };
}
