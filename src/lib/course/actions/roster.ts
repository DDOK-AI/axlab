// 구성원(보조강사·수강생 추가, CSV 일괄 등록, 비밀번호 초기화, 내보내기).
import { api } from '@/lib/api';
import { EMAIL_RE, MIN_PW } from '../data';
import type { Assist, AssistForm, Student, XlRow } from '../types';
import type { CourseActions } from '../store';
import { apiAction, busyGuard, type StoreCtx } from './ctx';

export type RosterActions = Pick<CourseActions, 'addAssist' | 'addStudent' | 'registerExcel' | 'removeAssist' | 'resetStudentPw' | 'setResetPw' | 'confirmResetPw' | 'removeStudent' | 'openAssist' | 'openStudent' | 'openExcel' | 'pickXlFile'>;

export function rosterActions(ctx: StoreCtx): RosterActions {
  const { set, get, opts } = ctx;
  // 명단 API (/api/courses/<id>/members…) — 실패하면 토스트 후 null
  const membersUrl = (rest = '') => '/api/courses/' + encodeURIComponent(opts.courseId || '') + '/members' + rest;
  const rosterCall = apiAction(ctx, (r) =>
    // 서버 문구 src/server/roster.ts ID_TAKEN
    r.status === 409 && r.data && r.data.error === '이미 다른 과정에서 쓰는 아이디예요' ? r.data.error
      : r.status === 409 ? '이미 이 과정에 등록된 사람이에요'
      : r.status === 403 ? '수강생을 관리할 권한이 없어요'
      : r.status === 400 ? '입력한 내용을 확인해 주세요'
      : '저장하지 못했어요. 잠시 후 다시 시도해 주세요');
  // 같은 요청을 두 번 보내지 않는다(버튼 연타)
  const once = busyGuard();
  return {
    // 보조강사: 로그인 아이디 = 이메일, 새 계정이면 강사가 정한 초기 비밀번호(초대 메일 없음)
    addAssist: () => once(async () => {
      const f = get().asForm;
      const name = f.name.trim();
      const email = f.email.trim();
      if (!name || !EMAIL_RE.test(email) || f.pw.length < MIN_PW) return;
      const perms = (Object.keys(f.perms) as (keyof AssistForm['perms'])[]).filter((k) => f.perms[k]);
      const r = await rosterCall<{ assist: Assist; existing: boolean }>('POST', membersUrl(), { role: 'assistant', name: name, email: email, perms: perms, password: f.pw });
      if (!r) return;
      set({ csAssist: get().csAssist.concat([r.assist]), csModal: null });
      get().showToast(r.existing
        ? r.assist.name + ' 님을 보조강사로 추가했어요. 이미 있는 계정이라 비밀번호는 그대로예요'
        : r.assist.name + ' 님을 보조강사로 추가했어요. 초기 비밀번호를 본인에게 알려 주세요');
    }),
    addStudent: () => once(async () => {
      const f = get().stForm;
      const name = f.name.trim();
      const email = f.email.trim();
      if (!name && !email) return;
      if (email && !EMAIL_RE.test(email)) return;
      if (get().csStudents.some((x) => (email ? x.email === email.toLowerCase() : (!x.email && x.name === name)))) return;
      if (f.pw.length < MIN_PW) return;
      const r = await rosterCall<{ student: Student; existing: boolean }>('POST', membersUrl(), { name: name, email: email, password: f.pw });
      if (!r) return;
      set({ csStudents: get().csStudents.concat([r.student]), csModal: null });
      const who = r.student.name || r.student.email;
      get().showToast(r.existing ? who + ' 등록 완료 · 이미 있는 계정이라 비밀번호는 그대로예요' : who + ' 등록 완료 · 초기 비밀번호 ' + f.pw);
    }),
    registerExcel: () => once(async () => {
      const xl = get().xl;
      if (!xl.csv || !xl.rows.some((r) => r.ok) || xl.pw.length < MIN_PW) return;
      const r = await rosterCall<{ rows: XlRow[]; added: Student[] }>('POST', membersUrl('/import'), { csv: xl.csv, password: xl.pw });
      if (!r) return;
      if (!r.added.length) {
        get().setForm('xl', { rows: r.rows });
        get().showToast('등록할 수 있는 행이 없어요');
        return;
      }
      set({ csStudents: get().csStudents.concat(r.added), csModal: null });
      get().showToast(r.added.length + '명을 등록했어요. 초기 비밀번호는 목록에서 확인하세요');
    }),

    // 구성원 (renderVals csAssistRows / stRows)
    removeAssist: (a) => get().askThen({ title: a.name + ' 님을 내보낼까요?', text: '이 과정의 보조강사 권한이 바로 사라져요.', okLabel: '내보내기', run: async () => {
      if (!a.id || !(await rosterCall('DELETE', membersUrl('/' + encodeURIComponent(a.id))))) return;
      set({ csAssist: get().csAssist.filter((x) => x.id !== a.id) });
      get().showToast(a.name + ' 님을 보조강사에서 내보냈어요');
    } }),
    // 원본은 확인 후 자동 생성했지만, 초기 비밀번호는 강사가 직접 정한다 → 입력 모달
    resetStudentPw: (st) => set({ csModal: 'resetPw', pwReset: { st: st, pw: '' } }),
    setResetPw: (pw) => set({ pwReset: Object.assign({}, get().pwReset, { pw: pw }) }),
    confirmResetPw: () => once(async () => {
      const { st, pw } = get().pwReset;
      if (!st || !st.id || pw.length < MIN_PW) return;
      const who = st.name || st.email;
      const r = await rosterCall<{ student: Student }>('PATCH', membersUrl('/' + encodeURIComponent(st.id)), { password: pw });
      if (!r) return;
      set({ csStudents: get().csStudents.map((y) => (y.id === st.id ? r.student : y)), csModal: null, pwReset: { st: null, pw: '' } });
      get().showToast(who + ' 님의 비밀번호를 초기화했어요. 새 초기 비밀번호를 본인에게 알려 주세요');
    }),
    removeStudent: (st) => {
      const who = st.name || st.email;
      get().askThen({ title: who + ' 님을 내보낼까요?', text: '이 과정에 더 이상 들어올 수 없어요. 제출한 기록은 남아요.', okLabel: '내보내기', run: async () => {
        if (!st.id || !(await rosterCall('DELETE', membersUrl('/' + encodeURIComponent(st.id))))) return;
        set({ csStudents: get().csStudents.filter((y) => y.id !== st.id) });
        get().showToast(who + ' 님을 과정에서 내보냈어요');
      } });
    },
    openAssist: () => set({ csModal: 'assist', asForm: { name: '', email: '', pw: '', perms: { quiz: true, files: true, students: false, notice: true } } }),
    openStudent: () => set({ csModal: 'student', stForm: { name: '', email: '', pwMode: 'manual', pw: '' } }),
    openExcel: () => set({ csModal: 'excel', xl: { file: '', csv: '', rows: [], pwMode: 'same', pw: '' } }),
    // 이번 단계는 CSV(UTF-8, 헤더 `이름,이메일`)만 — 서버가 읽고 행마다 등록 가능 여부를 돌려준다(dryRun)
    pickXlFile: async (f) => {
      if (!f) return;
      if (!/\.csv$/i.test(f.name)) { get().showToast('지금은 CSV(UTF-8) 파일만 올릴 수 있어요'); return; }
      const text = await f.text().catch(() => null);
      if (text === null) { get().showToast('파일을 읽지 못했어요'); return; }
      get().setForm('xl', { file: f.name, csv: '', rows: [], busy: true });
      const r = await api<{ rows?: XlRow[]; error?: string }>('POST', membersUrl('/import'), { csv: text, dryRun: true });
      if (get().xl.file !== f.name) return;
      if (!r.ok || !r.data || !r.data.rows) {
        get().setForm('xl', { file: '', busy: false });
        get().showToast(r.status === 400 ? '첫 줄이 이름,이메일 인 CSV(UTF-8) 파일인지 확인해 주세요' : r.status === 403 ? '수강생을 관리할 권한이 없어요' : '파일을 확인하지 못했어요. 잠시 후 다시 시도해 주세요');
        return;
      }
      get().setForm('xl', { csv: text, rows: r.data.rows, busy: false });
    },
  };
}
