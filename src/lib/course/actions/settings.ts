// 과정 설정(기능·기본 정보·입장·실습 환경·실습 자료)과 키·환경 변수·학습자 키(프로토타입 화면).
import { kstMonthDay } from '@/lib/time';
import { AI_KEY_RE, FEATURES, IMAGE_OPTIONS, KEY_CARDS, fmtSize, gen4, hhmm, stamp } from '../data';
import type { FeatureId } from '../types';
import type { CourseActions, CourseDto } from '../store';
import { apiAction, toArr, type StoreCtx } from './ctx';

export type SettingsActions = Pick<CourseActions, 'startEnvJob' | 'setFeature' | 'saveBasic' | 'entryToggle' | 'entryToggleAccount' | 'entryCopyPin' | 'entryRegenPin' | 'entrySave' | 'removePkg' | 'setRuntimeEnv' | 'saveRuntime' | 'setAi' | 'aiRunTest' | 'aiSaveKey' | 'aiStartEdit' | 'aiCancelEdit' | 'aiRemoveKey' | 'aiSaveSettings' | 'setKey' | 'keyRunTest' | 'keySaveKey' | 'keyStartEdit' | 'keyCancelEdit' | 'keyRemove' | 'envSetRow' | 'envAdd' | 'envRemove' | 'envToggleShow' | 'envRevert' | 'envSave' | 'orIssue' | 'orIssueAll' | 'orRevoke'>;

export function settingsActions(ctx: StoreCtx): SettingsActions {
  const { set, get, tm, courseUrl, focusLater } = ctx;
  // 과정 설정 저장 (PATCH /api/courses/<id>) — 성공하면 응답의 과정, 실패하면 토스트 후 null
  const courseCall = apiAction(ctx, (r) =>
    // 서버 문구는 src/server/courses.ts ENTRY_PASSWORD_REQUIRED
    r.status === 400 && r.data && r.data.error === 'Entry password required' ? '입장 비밀번호(숫자 4자리)를 먼저 정해 주세요'
      : r.status === 409 ? '이미 다른 과정에서 쓰는 PIN이에요' : r.status === 403 ? '과정 설정을 바꿀 권한이 없어요' : '저장하지 못했어요. 잠시 후 다시 시도해 주세요');
  const patchCourse = (body: Record<string, unknown>): Promise<CourseDto | null> =>
    courseCall<{ course?: CourseDto }, CourseDto>('PATCH', courseUrl, body, (d) => d.course);
  return {
    startEnvJob: (list) => {
      const arr = toArr(list);
      if (!arr.length) return;
      const total = arr.reduce((n, f) => n + (f.size || 0), 0);
      const name = arr.length === 1 ? arr[0].name : arr.length + '개 파일';
      clearInterval(tm.jobT);
      set({ envJob: { name: name, count: arr.length, size: total, progress: 0, stage: 'upload' } });
      tm.jobT = setInterval(() => {
        const j = get().envJob;
        if (!j) { clearInterval(tm.jobT); return; }
        let p = j.progress + 14;
        let stage = j.stage;
        if (p >= 100 && stage === 'upload') { stage = 'convert'; p = 0; }
        else if (p >= 100 && stage === 'convert') {
          clearInterval(tm.jobT);
          set({ envJob: null, csPkg: { file: 'practice.tar.gz', files: j.count, size: fmtSize(Math.max(1024, Math.round(j.size * 0.42))), date: kstMonthDay(Date.now()) + ' ' + hhmm(), by: '나' } });
          get().showToast('tar.gz 변환이 끝나 실습 자료를 바꿨어요');
          return;
        }
        set({ envJob: Object.assign({}, j, { progress: Math.min(p, 100), stage: stage }) });
      }, 220);
    },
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
    entryRegenPin: async () => {
      const c = await patchCourse({ entry: { regenPin: true } });
      if (!c || !c.pin) return;
      get().setForm('entry', { pin: c.pin, pinDraft: c.pin });
      get().showToast('과정 PIN을 ' + c.pin + '(으)로 바꿨어요');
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
    removePkg: () => get().askThen({ title: '실습 자료를 삭제할까요?', text: '새로 만들어지는 실습 환경은 빈 프로젝트로 시작해요. 이미 켜진 환경에는 영향이 없어요.', run: () => { set({ csPkg: null }); get().showToast('실습 자료를 삭제했어요'); } }),
    // renderVals rt.onEnv — 고르는 즉시 적용
    setRuntimeEnv: async (v) => {
      const o = IMAGE_OPTIONS.find((x) => x.v === v) || IMAGE_OPTIONS[0];
      if (!(await patchCourse({ ide: o.ide }))) return;
      set({ ideOverride: o.ide, csImage: o.v, rtDraft: { env: null } });
      get().showToast('실습 환경을 바꿨어요');
    },
    saveRuntime: async () => {
      const st = get();
      const rtEnv = st.rtDraft.env || st.csImage || (st.ide() === 'vscode' ? 'vscode-base' : 'jupyter-data');
      const o = IMAGE_OPTIONS.find((x) => x.v === rtEnv) || IMAGE_OPTIONS[0];
      if (!(await patchCourse({ ide: o.ide }))) return;
      set({ ideOverride: o.ide, csImage: o.v, rtDraft: { env: null } });
      get().showToast('실습 환경을 저장했어요');
    },

    // AI 튜터 API 키 (renderVals aiV)
    setAi: (p) => set({ ai: Object.assign({}, get().ai, p) }),
    aiRunTest: () => {
      get().setAi({ testing: true, test: null });
      clearTimeout(tm.aiT);
      tm.aiT = setTimeout(() => {
        const d = get().ai.draft;
        set({ ai: Object.assign({}, get().ai, { testing: false, test: AI_KEY_RE.test(d) ? 'ok' : 'fail' }) });
      }, 1200);
    },
    aiSaveKey: () => {
      get().setAi({ hasKey: true, last4: get().ai.draft.slice(-4), savedAt: stamp(), editing: false, draft: '', test: null });
      get().showToast('API 키를 저장했어요');
    },
    aiStartEdit: () => { get().setAi({ editing: true, draft: '', test: null }); focusLater('ai-key', 30); },
    aiCancelEdit: () => get().setAi({ editing: false, draft: '', test: null }),
    aiRemoveKey: () => get().askThen({ title: 'API 키를 삭제할까요?', text: '삭제하면 새 키를 저장할 때까지 이 과정의 AI 튜터를 쓸 수 없어요.', run: () => { set({ ai: Object.assign({}, get().ai, { hasKey: false, last4: '', editing: false, draft: '', test: null }) }); get().showToast('API 키를 삭제했어요'); } }),
    aiSaveSettings: () => { const a = get().ai; get().setAi({ savedSettings: { model: a.model, monthly: a.monthly, perUser: a.perUser, alert: a.alert } }); get().showToast('AI 튜터 사용 설정을 저장했어요'); },

    // 관리 키 (renderVals keyV)
    setKey: (id, p) => set({ keys: Object.assign({}, get().keys, { [id]: Object.assign({}, get().keys[id], p) }) }),
    keyRunTest: (id) => {
      get().setKey(id, { testing: true, test: null });
      clearTimeout(tm.kT[id]);
      tm.kT[id] = setTimeout(() => {
        const cur = get().keys[id];
        set({ keys: Object.assign({}, get().keys, { [id]: Object.assign({}, cur, { testing: false, test: KEY_CARDS[id].pattern.test(cur.draft) ? 'ok' : 'fail' }) }) });
      }, 1100);
    },
    keySaveKey: (id) => { get().setKey(id, { hasKey: true, last4: get().keys[id].draft.slice(-4), savedAt: stamp(), editing: false, draft: '', test: null }); get().showToast(KEY_CARDS[id].label + '를 저장했어요'); },
    keyStartEdit: (id) => { get().setKey(id, { editing: true, draft: '', test: null }); focusLater('key-' + id, 30); },
    keyCancelEdit: (id) => get().setKey(id, { editing: false, draft: '', test: null }),
    keyRemove: (id) => get().askThen({ title: KEY_CARDS[id].label + '를 삭제할까요?', text: KEY_CARDS[id].removeText, run: () => { get().setKey(id, { hasKey: false, last4: '', editing: false, draft: '', test: null }); get().showToast(KEY_CARDS[id].label + '를 삭제했어요'); } }),

    // 환경 변수 (renderVals envV)
    envSetRow: (id, p) => set({ envRows: get().envRows.map((r) => (r.id === id ? Object.assign({}, r, p) : r)) }),
    envAdd: () => {
      const id = 'e' + Date.now();
      set({ envRows: get().envRows.concat([{ id: id, k: '', v: '' }]), envShow: Object.assign({}, get().envShow, { [id]: true }) });
    },
    envRemove: (id) => set({ envRows: get().envRows.filter((x) => x.id !== id) }),
    envToggleShow: (id) => set({ envShow: Object.assign({}, get().envShow, { [id]: !get().envShow[id] }) }),
    envRevert: () => {
      const saved: [string, string][] = JSON.parse(get().envSaved);
      set({ envRows: saved.map((kv, i) => ({ id: 'r' + i + Date.now(), k: kv[0], v: kv[1] })), envShow: {} });
    },
    envSave: () => {
      const clean = get().envRows.filter((r) => r.k.trim() || r.v).map((r) => Object.assign({}, r, { k: r.k.trim() }));
      set({ envRows: clean, envSaved: JSON.stringify(clean.map((r) => [r.k, r.v])), envShow: {} });
      get().showToast('환경 변수를 저장했어요');
    },

    // OpenRouter 학습자 키 (renderVals orV)
    orIssue: (list) => {
      const next = Object.assign({}, get().orIssued);
      list.forEach((n) => { next[n] = { last4: gen4(), used: 0, at: stamp(), state: 'active' }; });
      set({ orIssued: next });
    },
    orIssueAll: () => {
      const st = get();
      const lim = Number(st.orLimit);
      const names = st.csStudents.map((x) => x.name || x.email).filter(Boolean);
      const pending = names.filter((n) => !st.orIssued[n] || st.orIssued[n].state !== 'active');
      get().orIssue(pending);
      get().showToast(pending.length + '명에게 키를 발급했어요 · 1인 한도 $' + lim);
    },
    orRevoke: (n) => get().askThen({ title: n + ' 님의 키를 회수할까요?', text: '바로 쓸 수 없게 돼요. 실습 코드에서 이 키를 쓰던 부분은 오류가 나요.', okLabel: '회수', run: () => { set({ orIssued: Object.assign({}, get().orIssued, { [n]: Object.assign({}, get().orIssued[n], { state: 'revoked' as const }) }) }); get().showToast(n + ' 님의 키를 회수했어요'); } }),
  };
}
