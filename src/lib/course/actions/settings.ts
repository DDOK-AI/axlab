// 과정 설정(기능·기본 정보·입장·실습 환경·실습 자료)과 키·환경 변수·학습자 키(프로토타입 화면).
import { kstHm, kstMonthDay, kstStamp } from '@/lib/time';
import { api, sendFilesWithProgress } from '@/lib/api';
import { FEATURES, KEY_CARDS, fmtSize } from '../data';
import { ENV_KEEP_MARK, envSnapshot, isReservedEnv } from '../env';
import { PRACTICE_EXTRA_MAX, requirementProblem, validateRequirement, type PracticePreset } from '../practice';
import type { CsPkg, EnvRow, FeatureId, Ide, KeyId, OrLearner } from '../types';
import type { CourseActions, CourseDto } from '../store';
import { apiAction, busyGuard, toArr, type StoreCtx } from './ctx';

/** GET·PUT /api/courses/<id>/env 의 항목 (src/server/course-env.ts EnvItem) — value 는 ?reveal=1 일 때만 */
export interface EnvItemDto {
  name: string;
  hasValue: boolean;
  value?: string;
  /** 예약 이름(예약 목록이 넓어지기 전에 저장됨 — 전달되지 않는다) */
  reserved?: true;
}
/** GET·PUT /api/courses/<id>/practice (src/server/practice.ts Practice) */
export interface PracticeDto {
  ide: Ide;
  preset: PracticePreset;
  extra: string[];
}

/** 환경 변수 첫 상태: 저장된 이름은 값 없이(keep) — 값은 "값 보기"에서 받는다. 풀 수 없는 값(lost)은 다시 넣어야 한다 */
export function envState(env: EnvItemDto[] = []): { envRows: EnvRow[]; envSaved: string; envShow: Record<string, boolean> } {
  // 예약 이름 행은 값을 받지 않고 늘 그대로 두기(keep)로 돌려보낸다(서버가 새 값은 거부, keep 만 받는다)
  const rows: EnvRow[] = env.map((e, i) => (e.reserved ? { id: 'r' + i, k: e.name, v: '', keep: true, stored: true, reserved: true }
    : e.hasValue ? { id: 'r' + i, k: e.name, v: '', keep: true, stored: true } : { id: 'r' + i, k: e.name, v: '', lost: true }));
  return { envRows: rows, envSaved: envSnapshot(rows), envShow: {} };
}

/** GET·POST /api/courses/<id>/materials (src/server/materials.ts MaterialsView) */
export interface MaterialsDto {
  version: number;
  sha256: string;
  size: number;
  fileCount: number;
  createdAt: number;
  by: string;
}
export const MATERIALS_FILE = 'materials.tar.gz';
/** 서버 묶음 정보 → 설정 화면 카드 */
export const materialsPkg = (m: MaterialsDto): CsPkg => ({ version: m.version, file: MATERIALS_FILE, files: m.fileCount, size: fmtSize(m.size), date: kstMonthDay(m.createdAt) + ' ' + kstHm(m.createdAt), by: m.by });

// 서버 문구(src/server/materials.ts·files.ts) → 화면 문구
function materialsErrorText(r: { status: number; data?: { error?: string } | null }, maxMb: number): string {
  const e = r.data?.error ?? '';
  if (r.status === 0) return '업로드가 끊겼어요. 연결을 확인하고 다시 올려 주세요';
  // 서버가 한국어로 준 안내(이름 겹침·Windows 금지 이름 — 파일 이름을 적는다)는 그대로
  if (/[가-힣]/.test(e)) return e;
  if (r.status === 403) return '실습 자료를 바꿀 권한이 없어요';
  if (e === 'Storage quota exceeded') return '과정 저장 공간이 모자라요. 쓰지 않는 자료를 지운 뒤 다시 올려 주세요';
  if (r.status === 413) return '파일이 너무 커요. 한 번에 ' + maxMb + 'MB까지 올릴 수 있고, zip 은 풀었을 때 1GB까지예요';
  if (e === 'Materials zip has an unsafe path') return 'zip 안에 쓸 수 없는 경로(../, 절대 경로, 링크)가 있어요';
  if (e === 'Too many files') return '파일은 5,000개까지 묶을 수 있어요';
  if (e === 'Not a valid zip file') return 'zip 파일을 열 수 없어요. 파일을 확인해 주세요';
  if (e === 'Duplicate file names') return '이름이 겹치는 파일이 있어요';
  if (e === 'No files') return '묶을 파일이 없어요';
  return '실습 자료를 올리지 못했어요. 잠시 후 다시 시도해 주세요';
}

/** 직접 추가에서 받을 수 없는 줄의 화면 문구 */
export const requirementMessage = (line: string): string =>
  requirementProblem(line) === 'kernel' ? 'ipykernel 은 묶음의 고정 버전(7.4.0)을 써요. 직접 추가에서 빼 주세요'
    : '"' + line + '" 줄은 쓸 수 없어요. 패키지 이름과 버전 지정자만 적어 주세요 (예: pandas>=2)';

/** 직접 추가 textarea → 줄 목록(빈 줄 뺌) */
export const extraLines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// 서버 문구(src/server/course-env.ts) → 화면 문구
function envErrorText(r: { status: number; data?: { error?: string } | null }): string {
  const e = r.data?.error ?? '';
  if (r.status === 403) return '환경 변수를 바꿀 권한이 없어요';
  if (r.status === 413) return '환경 변수 값이 너무 커요. 값 하나는 4KB, 모두 합쳐 64KB까지예요';
  if (e === 'Reserved env name') return '시스템이 쓰는 이름은 저장할 수 없어요';
  if (e === 'Env value must be entered again') return '저장된 값을 읽을 수 없는 항목이 있어요. 값을 다시 입력해 주세요';
  if (e === 'Duplicate env name') return '이름이 겹치는 항목이 있어요';
  if (e.startsWith('Too many env vars')) return '환경 변수는 50개까지 저장할 수 있어요';
  if (e === 'Invalid env name') return '이름은 영문 대문자, 숫자, _만 쓸 수 있어요';
  return '환경 변수를 저장하지 못했어요. 잠시 후 다시 시도해 주세요';
}

/** GET·PUT /api/courses/<id>/keys (src/server/learner-keys.ts) — 키 값은 없다 */
export interface KeysDto {
  management: { hasKey: boolean; last4: string; savedAt: number | null; unreadable: boolean };
  /** RunPod 관리 키 (GET /keys 에만 — src/server/runpod/keys.ts) */
  runpod?: { hasKey: boolean; last4: string; savedAt: number | null; unreadable: boolean };
  openaiCompat?: boolean;
  learners?: OrLearner[];
}

// 서버 문구(src/server/learner-keys.ts) → 화면 문구. 서버가 한국어로 준 안내는 그대로 보인다
function keysErrorText(r: { status: number; data?: { error?: string } | null }): string {
  const e = r.data?.error ?? '';
  if (/[가-힣]/.test(e)) return e;
  if (r.status === 403) return '키를 다룰 권한이 없어요';
  if (r.status === 400 && e === 'Invalid key') return '키 형식을 확인해 주세요';
  if (r.status === 400 && e === 'Invalid limit') return '1인 한도는 0보다 크고 1,000 이하여야 해요';
  return '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요';
}

interface IssueDto {
  issued: string[];
  skipped: string[];
  failed: { userId: string; error: string }[];
}
function issueToast(r: IssueDto, limit: number): string {
  const ok = r.issued.length ? r.issued.length + '명에게 키를 발급했어요 · 1인 한도 $' + limit : '새로 발급할 사람이 없어요';
  return r.failed.length ? ok + ' · ' + r.failed.length + '명은 발급하지 못했어요 (' + r.failed[0].error + ')' : ok;
}

export type SettingsActions = Pick<CourseActions, 'uploadMaterials' | 'setFeature' | 'saveBasic' | 'entryToggle' | 'entryToggleAccount' | 'entryCopyPin' | 'entryRegenPin' | 'entrySave' | 'removePkg' | 'setRuntimeIde' | 'setRuntimeDraft' | 'saveRuntime' | 'setKey' | 'keyRunTest' | 'keySaveKey' | 'keyStartEdit' | 'keyCancelEdit' | 'keyRemove' | 'envSetRow' | 'envAdd' | 'envRemove' | 'envToggleShow' | 'envRevert' | 'envSave' | 'keysLoad' | 'setOpenaiCompat' | 'orIssue' | 'orIssueAll' | 'orRevoke'>;

export function settingsActions(ctx: StoreCtx): SettingsActions {
  const { set, get, courseUrl, focusLater } = ctx;
  // 과정 설정 저장 (PATCH /api/courses/<id>) — 성공하면 응답의 과정, 실패하면 토스트 후 null
  const courseCall = apiAction(ctx, (r) =>
    // 서버 문구는 src/server/courses.ts ENTRY_PASSWORD_REQUIRED
    r.status === 400 && r.data && r.data.error === 'Entry password required' ? '입장 비밀번호(숫자 4자리)를 먼저 정해 주세요'
      : r.status === 409 ? '이미 다른 과정에서 쓰는 PIN이에요' : r.status === 403 ? '과정 설정을 바꿀 권한이 없어요' : '저장하지 못했어요. 잠시 후 다시 시도해 주세요');
  const patchCourse = (body: Record<string, unknown>): Promise<CourseDto | null> =>
    courseCall<{ course?: CourseDto }, CourseDto>('PATCH', courseUrl, body, (d) => d.course);
  const envCall = apiAction(ctx, envErrorText);
  const keyCall = apiAction(ctx, keysErrorText);
  const keyGuard = busyGuard();
  const keyUrl = (id: KeyId) => courseUrl + (id === 'runpod' ? '/keys/runpod' : '/keys');
  const envGuard = busyGuard();
  const revealCall = apiAction(ctx, (r) => (r.status === 403 ? '값을 볼 권한이 없어요' : '값을 불러오지 못했어요. 잠시 후 다시 시도해 주세요'));
  const practiceCall = apiAction(ctx, (r) =>
    r.status === 403 ? '실습 환경을 바꿀 권한이 없어요'
      : r.status === 400 && r.data?.error === 'ipykernel is fixed by the preset' ? 'ipykernel 은 묶음의 고정 버전(7.4.0)을 써요. 직접 추가에서 빼 주세요'
      : r.status === 400 && r.data?.error?.startsWith('Invalid requirement') ? '직접 추가에는 패키지 이름과 버전 지정자만 적을 수 있어요'
        : '실습 패키지를 저장하지 못했어요. 잠시 후 다시 시도해 주세요');
  const practiceGuard = busyGuard();
  const materialsGuard = busyGuard();
  const materialsDel = apiAction(ctx, (r) => (r.status === 403 ? '실습 자료를 지울 권한이 없어요' : r.status === 404 ? '이미 지워진 실습 자료예요' : r.status === 409 ? '그 사이 실습 자료가 바뀌었어요. 화면을 새로 고친 뒤 다시 확인해 주세요' : '실습 자료를 지우지 못했어요. 잠시 후 다시 시도해 주세요'));
  // "값 보기": 저장된 값을 한 번 받아(강사만) 아직 고치지 않은 행과 저장 스냅샷에 채운다 — 받은 뒤에도 바뀐 것 없음으로 보이게
  const revealEnv = async (): Promise<boolean> => {
    const env = await revealCall<{ env?: EnvItemDto[] }, EnvItemDto[]>('GET', courseUrl + '/env?reveal=1', undefined, (d) => d.env);
    if (!env) return false;
    const vals = new Map<string, string>();
    for (const e of env) if (e.value !== undefined) vals.set(e.name, e.value);
    const saved: [string, string][] = JSON.parse(get().envSaved);
    const reserved = new Set(get().envRows.filter((r) => r.reserved).map((r) => r.k));
    set({
      envRows: get().envRows.map((r) => (r.keep && !r.reserved && vals.has(r.k) ? Object.assign({}, r, { v: vals.get(r.k), keep: false }) : r)),
      envSaved: JSON.stringify(saved.map(([k, v]) => [k, v === ENV_KEEP_MARK && vals.has(k) && !reserved.has(k) ? vals.get(k) : v])),
    });
    return true;
  };
  return {
    // 실습 자료 올리기: XHR 업로드 진행률 → (본문을 다 보내면) 서버가 tar.gz 로 묶는 중 → 서버 결과로 카드를 바꾼다
    uploadMaterials: (list) => materialsGuard(async () => {
      const arr = toArr(list);
      if (!arr.length) return;
      const total = arr.reduce((n, f) => n + (f.size || 0), 0);
      const name = arr.length === 1 ? arr[0].name : arr.length + '개 파일';
      set({ envJob: { name: name, count: arr.length, size: total, progress: 0, stage: 'upload' } });
      const r = await sendFilesWithProgress<{ materials?: MaterialsDto; error?: string }>(courseUrl + '/materials', arr, {
        progress: (pct) => { const j = get().envJob; if (j && j.stage === 'upload') set({ envJob: Object.assign({}, j, { progress: pct }) }); },
        uploaded: () => { const j = get().envJob; if (j) set({ envJob: Object.assign({}, j, { progress: 100, stage: 'convert' }) }); },
      });
      set({ envJob: null });
      const m = r.ok && r.data ? r.data.materials : null;
      if (!m) { get().showToast(materialsErrorText(r, get().maxUploadMb)); return; }
      set({ csPkg: materialsPkg(m) });
      get().showToast('파일 ' + m.fileCount + '개를 tar.gz로 묶어 실습 자료를 바꿨어요');
    }),
    // renderVals featRows[].set — 하나 이상은 켜 둔다
    setFeature: async (id, on) => {
      const next = Object.assign({}, get().features, { [id]: on });
      if (!(Object.keys(next) as FeatureId[]).some((k) => next[k])) { get().showToast('기능을 하나 이상 켜 두어야 해요'); return; }
      const c = await patchCourse({ features: { [id]: on } });
      if (!c) return;
      set({ features: Object.assign({}, c.features) });
      const f = FEATURES.find((x) => x.id === id);
      get().showToast((f ? f.label : id) + ' 기능을 ' + (on ? '켰어요' : '껐어요'));
    },
    saveBasic: async () => {
      const b = get().csBasic;
      const c = await patchCourse({ basic: { name: b.name.trim(), startDate: b.start, endDate: b.end } });
      if (!c) return;
      set({ courseName: c.name, csBasic: Object.assign({}, get().csBasic, { name: c.name, start: c.startDate, end: c.endDate }) });
      get().showToast('기본 정보를 저장했어요');
    },
    // renderVals entry.toggle — PIN 입장 on/off
    entryToggle: async (v) => {
      if (!v && !get().entry.account) { get().showToast('입장 방식을 하나 이상 켜 두어야 해요'); return; }
      const c = await patchCourse({ entry: { pinEnabled: v } });
      if (!c) return;
      get().setForm('entry', { enabled: c.pinEnabled });
      get().showToast(v ? '비로그인 PIN 입장을 켰어요' : 'PIN 입장을 껐어요. 이제 PIN으로는 들어올 수 없어요');
    },
    entryToggleAccount: async (v) => {
      if (!v && !get().entry.enabled) { get().showToast('입장 방식을 하나 이상 켜 두어야 해요'); return; }
      const c = await patchCourse({ entry: { accountEnabled: v } });
      if (!c) return;
      get().setForm('entry', { account: c.accountEnabled });
      get().showToast(v ? '계정 로그인 입장을 켰어요' : '계정 로그인 입장을 껐어요');
    },
    entryCopyPin: () => get().showToast('과정 PIN ' + get().entry.pinDraft + '을 복사했어요'),
    // 새 PIN 은 서버가 겹치지 않게 골라 바로 저장한다
    // 입장 비밀번호 칸에 새 4자리를 넣어 두었으면 같이 저장한다 — 첫 PIN 은 비밀번호가 있어야 정할 수 있다(서버 규칙).
    // 그렇지 않으면 처음 여는 강사가 비밀번호를 넣고 "새 PIN" 을 눌러도 "비밀번호를 먼저 정해 주세요" 로 막혔다(2026-11-02 QA)
    entryRegenPin: async () => {
      const e0 = get().entry;
      const pwNew = /^\d{4}$/.test(e0.pwDraft) && e0.pwDraft !== e0.pw;
      const c = await patchCourse({ entry: pwNew ? { regenPin: true, password: e0.pwDraft } : { regenPin: true } });
      if (!c || !c.pin) return;
      get().setForm('entry', pwNew ? { pin: c.pin, pinDraft: c.pin, pw: e0.pwDraft, pwSet: c.hasEntryPassword } : { pin: c.pin, pinDraft: c.pin });
      get().showToast(pwNew ? '과정 PIN을 ' + c.pin + '(으)로 정하고 입장 비밀번호를 저장했어요' : '과정 PIN을 ' + c.pin + '(으)로 바꿨어요');
    },
    entrySave: async () => {
      const e2 = get().entry;
      // 입장 비밀번호 칸이 비어 있으면(이미 저장돼 있을 때) 비밀번호는 그대로 둔다
      const pwChanged = e2.pwDraft !== '' && e2.pwDraft !== e2.pw;
      const pinChanged = e2.pinDraft !== e2.pin;
      const msg = pinChanged && pwChanged ? '과정 PIN과 입장 비밀번호를 바꿨어요' : (pinChanged ? '과정 PIN을 ' + e2.pinDraft + '(으)로 바꿨어요' : '입장 비밀번호를 바꿨어요');
      const entry: Record<string, string> = {};
      if (pinChanged) entry.pin = e2.pinDraft;
      if (pwChanged) entry.password = e2.pwDraft;
      const c = await patchCourse({ entry });
      if (!c) return;
      get().setForm('entry', { pin: c.pin || '', pinDraft: c.pin || '', pw: pwChanged ? e2.pwDraft : e2.pw, pwSet: c.hasEntryPassword });
      get().showToast(msg);
    },
    removePkg: () => get().askThen({ title: '실습 자료를 삭제할까요?', text: '이제 자리에 앉는 교육생은 실습 자료를 받지 않아요. 교육생 PC에 이미 풀린 파일은 그대로예요.', run: async () => {
      const v = get().csPkg?.version;
      const ok = await materialsDel<{ ok?: boolean }, boolean>('DELETE', courseUrl + '/materials' + (v !== undefined ? '?version=' + v : ''), undefined, (d) => d.ok);
      if (!ok) return;
      set({ csPkg: null });
      get().showToast('실습 자료를 삭제했어요');
    } }),
    // 실습 IDE — 고르는 즉시 적용(과정 PATCH ide)
    setRuntimeIde: async (ide) => {
      const c = await patchCourse({ ide });
      if (!c) return;
      set({ ideOverride: c.ide });
      get().showToast('실습 IDE를 ' + (c.ide === 'vscode' ? 'VS Code' : 'Jupyter') + '(으)로 바꿨어요');
    },
    setRuntimeDraft: (p) => set({ rtDraft: Object.assign({}, get().rtDraft, p) }),
    // 패키지 묶음 + 직접 추가 → PUT /api/courses/<id>/practice
    saveRuntime: () => practiceGuard(async () => {
      const st = get();
      const preset = st.rtDraft.preset ?? st.practice.preset;
      const extra = st.rtDraft.extra === null ? st.practice.extra : extraLines(st.rtDraft.extra);
      const bad = extra.find((l) => !validateRequirement(l));
      if (bad) { get().showToast(requirementMessage(bad)); return; }
      if (extra.length > PRACTICE_EXTRA_MAX) { get().showToast('직접 추가는 ' + PRACTICE_EXTRA_MAX + '줄까지 적을 수 있어요'); return; }
      const p = await practiceCall<{ practice?: PracticeDto }, PracticeDto>('PUT', courseUrl + '/practice', { preset, extra }, (d) => d.practice);
      if (!p) return;
      set({ practice: { preset: p.preset, extra: p.extra.slice() }, rtDraft: { preset: null, extra: null } });
      get().showToast('실습 패키지를 저장했어요');
    }),

    // 관리 키 — 서버(OpenRouter: /api/courses/<id>/keys, RunPod: /keys/runpod)가 그 서비스에 확인하고 암호화해 저장한다. 화면에는 마지막 4자리만
    setKey: (id, p) => set({ keys: Object.assign({}, get().keys, { [id]: Object.assign({}, get().keys[id], p) }) }),
    keyRunTest: async (id) => {
      get().setKey(id, { testing: true, test: null });
      const r = await api<{ ok?: boolean; error?: string }>('POST', keyUrl(id), { key: get().keys[id].draft });
      // 연결이 안 된 것(502)은 키가 틀렸다는 뜻이 아니다 — 결과 표시 없이 토스트만
      get().setKey(id, { testing: false, test: r.ok ? 'ok' : r.status === 502 ? null : 'fail' });
      if (!r.ok) get().showToast(keysErrorText(r));
    },
    keySaveKey: (id) => keyGuard(async () => {
      const m = await keyCall<KeysDto, KeysDto['management']>('PUT', keyUrl(id), { key: get().keys[id].draft }, (d) => d.management);
      if (!m) return;
      get().setKey(id, { hasKey: m.hasKey, last4: m.last4, savedAt: m.savedAt ? kstStamp(m.savedAt) : '', editing: false, draft: '', test: null });
      get().showToast(KEY_CARDS[id].label + '를 저장했어요');
    }),
    keyStartEdit: (id) => { get().setKey(id, { editing: true, draft: '', test: null }); focusLater('key-' + id, 30); },
    keyCancelEdit: (id) => get().setKey(id, { editing: false, draft: '', test: null }),
    keyRemove: (id) => get().askThen({ title: KEY_CARDS[id].label + '를 삭제할까요?', text: KEY_CARDS[id].removeText, run: async () => {
      const ok = await keyCall<{ ok?: boolean }, boolean>('DELETE', keyUrl(id), undefined, (d) => d.ok);
      if (!ok) return;
      get().setKey(id, { hasKey: false, last4: '', editing: false, draft: '', test: null });
      get().showToast(KEY_CARDS[id].label + '를 삭제했어요');
    } }),
    // 키 탭을 열 때: 관리 키 상태·호환 옵션·학습자별 키 상태(사용량은 서버가 30초 캐시)
    keysLoad: async () => {
      const d = await keyCall<KeysDto>('GET', courseUrl + '/keys');
      if (!d) return;
      get().setKey('openrouter', { hasKey: d.management.hasKey, last4: d.management.last4, savedAt: d.management.savedAt ? kstStamp(d.management.savedAt) : '' });
      if (d.runpod) get().setKey('runpod', { hasKey: d.runpod.hasKey, last4: d.runpod.last4, savedAt: d.runpod.savedAt ? kstStamp(d.runpod.savedAt) : '' });
      set({ openaiCompat: !!d.openaiCompat, orLearners: d.learners ?? [] });
    },
    setOpenaiCompat: async (on) => {
      const r = await keyCall<{ openaiCompat?: boolean }, { openaiCompat: boolean }>('PATCH', courseUrl + '/keys', { openaiCompat: on }, (d) => (typeof d.openaiCompat === 'boolean' ? { openaiCompat: d.openaiCompat } : null));
      if (r) set({ openaiCompat: r.openaiCompat });
    },

    // 환경 변수 (renderVals envV) — 저장은 서버(PUT /api/courses/<id>/env). 저장된 값은 처음엔 받지 않는다(keep)
    envSetRow: (id, p) => set({
      envRows: get().envRows.map((r) => {
        // 예약 이름 행은 고치지 않는다(삭제만)
        if (r.id !== id || r.reserved) return r;
        const next = Object.assign({}, r, p);
        // 저장된 값을 받지 않은 행: 값을 새로 적으면 그 값으로, 이름을 바꾸면 값을 다시 넣어야 한다(값은 이름에 묶여 저장된다)
        if (r.keep && p.v !== undefined) next.keep = false;
        if (r.stored && p.k !== undefined && p.k !== r.k) Object.assign(next, { keep: false, lost: true, stored: false, v: '' });
        // 저장된 값이 있는 행에서 값을 적었다 모두 지우면 저장된 값 그대로(keep) — 빈 값으로 덮어 지우지 않게(지우려면 행 삭제)
        else if (r.stored && p.v === '') Object.assign(next, { keep: true });
        return next;
      }),
    }),
    envAdd: () => {
      const id = 'e' + Date.now();
      set({ envRows: get().envRows.concat([{ id: id, k: '', v: '' }]), envShow: Object.assign({}, get().envShow, { [id]: true }) });
    },
    envRemove: (id) => set({ envRows: get().envRows.filter((x) => x.id !== id) }),
    envToggleShow: async (id) => {
      const row = get().envRows.find((r) => r.id === id);
      if (!row) return;
      if (!get().envShow[id] && row.keep && !(await revealEnv())) return;
      set({ envShow: Object.assign({}, get().envShow, { [id]: !get().envShow[id] }) });
    },
    envRevert: () => {
      const saved: [string, string][] = JSON.parse(get().envSaved);
      // 값을 받은 행도 서버에는 같은 이름으로 저장돼 있다(stored). 빈 값 행은 stored 로 보지 않는다(풀 수 없던 값일 수 있어 keep 으로 되돌리지 않게)
      // 저장된 예약 이름(서버 EnvItem.reserved 와 같은 규칙 — openaiCompat 와 무관)은 다시 그대로 두기 행으로
      set({ envRows: saved.map((kv, i) => (kv[1] === ENV_KEEP_MARK ? { id: 'r' + i + Date.now(), k: kv[0], v: '', keep: true, stored: true, ...(isReservedEnv(kv[0]) ? { reserved: true } : {}) } : { id: 'r' + i + Date.now(), k: kv[0], v: kv[1], stored: kv[1] !== '' })), envShow: {} });
    },
    envSave: () => envGuard(async () => {
      const clean = get().envRows.filter((r) => r.k.trim() || r.v || r.keep).map((r) => Object.assign({}, r, { k: r.k.trim() }));
      const body = { env: clean.map((r) => (r.keep || r.reserved ? { name: r.k, keep: true } : { name: r.k, value: r.v })) };
      const saved = await envCall<{ env?: EnvItemDto[] }, EnvItemDto[]>('PUT', courseUrl + '/env', body, (d) => d.env);
      if (!saved) return;
      const rows = clean.map((r) => Object.assign({}, r, { lost: false, stored: r.keep || r.v !== '' }));
      set({ envRows: rows, envSaved: envSnapshot(rows), envShow: {} });
      get().showToast('환경 변수를 저장했어요');
    }),

    // OpenRouter 학습자 키 — 발급·회수는 서버(OpenRouter 에 요청)가 하고, 끝나면 목록을 다시 받는다
    orIssue: (userIds) => keyGuard(async () => {
      const r = await keyCall<IssueDto>('POST', courseUrl + '/keys/learners', { userIds, limitUsd: Number(get().orLimit) });
      if (!r) return;
      get().showToast(issueToast(r, Number(get().orLimit)));
      await get().keysLoad();
    }),
    orIssueAll: () => get().orIssue('all'),
    orRevoke: (userId) => {
      const name = get().orLearners.find((x) => x.userId === userId)?.name ?? '학습자';
      get().askThen({ title: name + ' 님의 키를 회수할까요?', text: '바로 쓸 수 없게 돼요. 실습 코드에서 이 키를 쓰던 부분은 오류가 나요.', okLabel: '회수', run: async () => {
        const ok = await keyCall<{ ok?: boolean }, boolean>('DELETE', courseUrl + '/keys/learners/' + encodeURIComponent(userId), undefined, (d) => d.ok);
        if (!ok) return;
        get().showToast(name + ' 님의 키를 회수했어요');
        await get().keysLoad();
      } });
    },
  };
}
