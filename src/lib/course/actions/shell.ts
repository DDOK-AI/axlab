// 셸(공통 동작·확인 창·탭·분할·교안 쪽 넘기기)과 AI 튜터.
import type { TutorSession } from '../types';
import { ME_ID, SLIDES, ZOOMS, hhmm, tutorReply } from '../data';
import type { CourseActions, CourseState } from '../store';
import type { StoreCtx } from './ctx';

// 모달·창을 모두 닫는 패치 (Esc, modalKey)
const CLOSE_MODALS: Partial<CourseState> = { uploadOpen: false, confirmOpen: false, pending: [], chModal: null, qm: null, qe: null, prefsOpen: false, csModal: null };

export type ShellActions = Pick<CourseActions, 'patch' | 'dispose' | 'onOutsidePointer' | 'onEscape' | 'ide' | 'showToast' | 'askThen' | 'guardLeave' | 'myId' | 'goTab' | 'toggleNav' | 'setMode' | 'toggleShare' | 'setForm' | 'askOk' | 'askCancel' | 'modalEscape' | 'openHelp' | 'logout' | 'startDrag' | 'dividerKey' | 'zoomIn' | 'zoomOut' | 'prevPage' | 'nextPage' | 'goInstructor' | 'newTutor' | 'sendTutor' | 'openFab'>;

export function shellActions(ctx: StoreCtx): ShellActions {
  const { set, get, props, tm, sock, focusLater } = ctx;
  return {
    patch: (p) => set(p),

    dispose: () => {
      clearTimeout(tm.toastT);
      if (tm.tick) clearInterval(tm.tick);
      clearTimeout(tm.tutorT);
      clearInterval(tm.jobT);
      clearTimeout(tm.aiT);
      clearTimeout(tm.kT.runpod);
      clearTimeout(tm.kT.openrouter);
      clearTimeout(tm.draftT);
      if (tm.dragCleanup) tm.dragCleanup();
      if (sock.client) { sock.client.close(); sock.client = null; }
    },

    onOutsidePointer: (t) => {
      if (!t || !t.closest) return;
      const st = get();
      const p: Partial<CourseState> = {};
      if (st.threadOf && !t.closest('.thread, .msg-tools, .thread-link, .scrim, .toast')) p.threadOf = null;
      if (st.pickerFor && !t.closest('.picker, .msg-tools, .react-add')) p.pickerFor = null;
      if (st.meMenu && !t.closest('.me-menu, .me-trigger')) p.meMenu = false;
      if (st.emojiOpen && !t.closest('.emoji-pop, .emoji-btn')) p.emojiOpen = false;
      if (Object.keys(p).length) set(p);
    },

    onEscape: () => {
      const st = get();
      if (st.ask) { set({ ask: null }); return; }
      if (st.seatView) { set({ seatView: null }); return; }
      if (st.uploadOpen || st.confirmOpen || st.chModal || st.qm || st.qe || st.prefsOpen || st.csModal) {
        set(CLOSE_MODALS);
        return;
      }
      if (st.meMenu || st.pickerFor || st.threadOf) set({ meMenu: false, pickerFor: null, threadOf: null });
    },

    ide: () => {
      const o = get().ideOverride;
      if (o) return o;
      return props.courseIde === 'vscode' ? 'vscode' : 'jupyter';
    },

    showToast: (msg) => {
      clearTimeout(tm.toastT);
      set({ toast: msg });
      tm.toastT = setTimeout(() => set({ toast: '' }), 2400);
    },

    // ---- 확인 모달 ----
    askThen: (o) => {
      set({ ask: { title: o.title, text: o.text || '', okLabel: o.okLabel || '삭제', cancelLabel: o.cancelLabel || '취소', danger: o.danger !== false, run: o.run } });
      focusLater('ask-ok', 30);
    },
    // 응시 중에 화면을 떠나려 할 때
    guardLeave: (go) => {
      const st = get();
      if (st.quizView === 'take' && !st.preview) {
        get().askThen({
          title: '응시를 끝낼까요?', text: '지금 나가면 고른 답으로 제출되고 응시 1회로 처리돼요.',
          okLabel: '제출하고 나가기', cancelLabel: '계속 풀기', danger: false,
          run: () => { void get().submitQuiz(); go(); }
        });
        return;
      }
      go();
    },
    // 현재 사용자는 역할과 상관없이 'me' (사람 정보는 state.me)
    myId: () => ME_ID,

    // ---- 셸 (renderVals 인라인 핸들러) ----
    goTab: (t) => get().guardLeave(() => {
      if (t === 'quiz') get().stopTimer();
      set(t === 'quiz' ? { tab: t, quizView: 'list', preview: false } : { tab: t });
    }),
    toggleNav: () => set({ navOpen: !get().navOpen }),
    setMode: (m) => set({ mode: m }),
    toggleShare: () => {
      const v = !get().sharing;
      set({ sharing: v });
      get().showToast(v ? '학습자 교안을 지금 쪽(' + get().page + '쪽)에 맞췄어요' : '교안 공유를 멈췄어요');
    },
    setForm: (key, p) => set({ [key]: Object.assign({}, get()[key], p) } as Partial<CourseState>),
    askOk: () => { const r = get().ask && get().ask!.run; set({ ask: null }); if (r) r(); },
    askCancel: () => set({ ask: null }),
    modalEscape: () => set(CLOSE_MODALS),
    openHelp: () => { set({ meMenu: false }); get().showToast('도움말 페이지는 준비 중이에요'); },
    logout: () => { set({ meMenu: false }); get().showToast('프로토타입에서는 로그아웃할 수 없어요'); },

    // ---- 분할 드래그 ----
    startDrag: (e) => {
      const target = e.target as Element | null;
      const row = target && target.closest ? target.closest('.split-row') : null;
      if (!row) return;
      e.preventDefault();
      const rect = row.getBoundingClientRect();
      const move = (ev: PointerEvent) => {
        let p = ((ev.clientX - rect.left) / rect.width) * 100;
        p = Math.max(25, Math.min(75, p));
        set({ split: Math.round(p) });
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        tm.dragCleanup = null;
        set({ dragging: false });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      tm.dragCleanup = up;
      set({ dragging: true });
    },
    dividerKey: (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); set({ split: Math.max(25, get().split - 5) }); }
      if (e.key === 'ArrowRight') { e.preventDefault(); set({ split: Math.min(75, get().split + 5) }); }
    },
    zoomIn: () => { const i = ZOOMS.indexOf(get().zoom); set({ zoom: ZOOMS[Math.min(ZOOMS.length - 1, i + 1)] }); },
    zoomOut: () => { const i = ZOOMS.indexOf(get().zoom); set({ zoom: ZOOMS[Math.max(0, i - 1)] }); },
    prevPage: () => set({ page: Math.max(1, get().page - 1) }),
    nextPage: () => set({ page: Math.max(1, Math.min(get().csSlide?.pages || SLIDES.length, get().page + 1)) }),
    goInstructor: () => {
      const p = get().instructorPage;
      if (get().page !== p) { set({ page: p }); get().showToast('강사가 보는 ' + p + '쪽으로 이동했어요'); }
    },

    // ---- AI 튜터 ----
    newTutor: () => {
      const st = get();
      const cur = st.tutorSessions.find((x) => x.id === st.tutorActive);
      if (cur && cur.msgs.length === 0) return;
      const id = 's' + Date.now();
      set({ tutorSessions: [{ id: id, title: '새 대화', time: hhmm(), group: '오늘', msgs: [] } as TutorSession].concat(st.tutorSessions), tutorActive: id, tutorDraft: '' });
    },
    sendTutor: (text) => {
      const t = String(text != null ? text : get().tutorDraft).trim();
      if (!t || get().tutorTyping) return;
      // 대화가 하나도 없거나 선택된 대화가 없으면 새 대화부터 만든다
      if (!get().tutorSessions.some((x) => x.id === get().tutorActive)) get().newTutor();
      const id = get().tutorActive;
      const now = hhmm();
      set({
        tutorSessions: get().tutorSessions.map((x) => (x.id === id ? Object.assign({}, x, { title: x.msgs.length ? x.title : t.slice(0, 24), time: now, group: '오늘', msgs: x.msgs.concat([{ role: 'user', time: now, text: t }]) }) : x)),
        tutorDraft: '', tutorTyping: true
      });
      clearTimeout(tm.tutorT);
      tm.tutorT = setTimeout(() => {
        set({
          tutorSessions: get().tutorSessions.map((x) => (x.id === id ? Object.assign({}, x, { msgs: x.msgs.concat([{ role: 'ai', time: hhmm(), text: tutorReply(t) }]) }) : x)),
          tutorTyping: false
        });
      }, 1100);
    },
    // renderVals fab.open
    openFab: () => { set({ fabOpen: true }); focusLater('fab-input', 40); },
  };
}
