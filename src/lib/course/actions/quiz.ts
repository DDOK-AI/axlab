// 퀴즈: 응시(시작·임시 저장·제출·타이머)와 관리(설정·문제·공개·삭제).
import { kstYmd } from '@/lib/time';
import { api } from '@/lib/api';
import { QUIZ_PAGE, isAnswered, isComposing, limitOf, ms, nowMs, quizStats } from '../data';
import type { Answers, QuestionForm, QuestionMc, QuestionSa, Quiz, QuizGraded, QuizListView, QuizMetaForm, QuizSubmitResult } from '../types';
import type { CourseActions, CourseState } from '../store';
import { apiAction, busyGuard, type StoreCtx } from './ctx';

// 서버 퀴즈 목록 → 스토어 상태 (수강생: 내 제출·서버 채점 결과, 스태프: 응시 현황 입력)
export function quizState(v: QuizListView): Partial<CourseState> {
  if (v.role === 'staff') return { quizzes: v.quizzes, quizLearners: v.learners, quizSubs: v.subs, quizManage: true };
  const results: Record<string, Answers> = {};
  const attempts: Record<string, number> = {};
  const graded: Record<string, QuizGraded> = {};
  for (const id of Object.keys(v.mine)) {
    const m = v.mine[id];
    if (m.answers) results[id] = m.answers;
    attempts[id] = m.used;
    graded[id] = { score: m.score, correct: m.correct };
  }
  return { quizzes: v.quizzes, results: results, attempts: attempts, graded: graded, quizManage: false };
}

export type QuizActions = Pick<CourseActions, 'startQuiz' | 'refreshQuizzes' | 'viewResult' | 'stopTimer' | 'tick' | 'setAnswer' | 'goQ' | 'saveDraft' | 'submitQuiz' | 'curQuiz' | 'manageQuiz' | 'openQuizMeta' | 'qmSet' | 'qmError' | 'qmValid' | 'saveQuizMeta' | 'setVisible' | 'blankQ' | 'openQEdit' | 'qeSet' | 'qeValid' | 'saveQ' | 'deleteQ' | 'backToList' | 'trySubmit' | 'removeQuiz' | 'takeKey'>;

export function quizActions(ctx: StoreCtx): QuizActions {
  const { set, get, opts, tm } = ctx;
  // 퀴즈 API (/api/courses/<id>/quizzes…)
  const quizUrl = (rest = '') => '/api/courses/' + encodeURIComponent(opts.courseId || '') + '/quizzes' + rest;
  const quizCall = apiAction(ctx, (r) => (r.status === 403 ? '퀴즈를 관리할 권한이 없어요'
    : r.status === 400 ? '입력한 내용을 확인해 주세요'
    : '저장하지 못했어요. 잠시 후 다시 시도해 주세요'));
  const replaceQuiz = (z: Quiz) => set({ quizzes: get().quizzes.map((x) => (x.id === z.id ? z : x)) });
  const quizOnce = busyGuard();
  return {
    // ---- 퀴즈 ----
    // 미리 풀어보기(스태프)는 화면에서만 — 기록하지 않는다. 실제 응시는 서버에 시작을 남긴다(startedAt).
    startQuiz: async (id, preview) => {
      const begin = (startedAt: number, attemptId: string | null, saved?: Answers) => {
        const draft = Object.assign({}, get().draftAns);
        // 이어 풀기면 서버에 임시 저장된 답부터
        draft[id] = Object.assign({}, saved || {});
        set({ tab: 'quiz', quizView: 'take', quizId: id, qIndex: 0, draftAns: draft, takeStart: startedAt, now: Date.now(), preview: !!preview, attemptId: attemptId });
        if (tm.tick) clearInterval(tm.tick);
        tm.tick = setInterval(() => get().tick(), 1000);
      };
      if (preview) { begin(Date.now(), null); return; }
      await quizOnce(async () => {
        const r = await api<{ attempt?: { id: string; elapsedMs: number; answers?: Answers }; error?: string }>('POST', quizUrl('/' + encodeURIComponent(id) + '/attempts'), {});
        if (r.ok && r.data && r.data.attempt) {
          // 서버 기준 경과 시간으로 타이머를 맞춘다(이어 풀기 포함)
          begin(Date.now() - r.data.attempt.elapsedMs, r.data.attempt.id, r.data.attempt.answers);
          return;
        }
        get().showToast(r.status === 409 && r.data && r.data.error === 'No attempts left' ? '응시 횟수를 모두 썼어요'
          : r.status === 409 ? '지금은 응시할 수 없어요'
          : '응시를 시작하지 못했어요. 잠시 후 다시 시도해 주세요');
        if (r.status === 409) await get().refreshQuizzes();
      });
    },
    // 서버에서 퀴즈 목록을 다시 받는다(공개 시점이 지난 결과·바뀐 퀴즈)
    refreshQuizzes: async () => {
      const r = await api<QuizListView>('GET', quizUrl());
      if (r.ok && r.data) set(quizState(r.data));
    },
    viewResult: (id) => {
      set({ quizView: 'result', quizId: id, preview: false, rIndex: 0 });
      void get().refreshQuizzes();
    },
    stopTimer: () => { if (tm.tick) clearInterval(tm.tick); tm.tick = null; },
    tick: () => {
      const st = get();
      if (st.quizView !== 'take') { get().stopTimer(); return; }
      const now = Date.now();
      const quiz = st.quizzes.find((z) => z.id === st.quizId);
      const lim = quiz ? limitOf(quiz) * 60 : 0;
      // 제한 시간 또는 응시 기간 종료 → 한 번만 자동 제출(타이머를 먼저 멈춘다).
      // 제출 요청이 실패해도 다시 시도하지 않는다 — 서버가 마감 뒤 임시 저장 답으로 강제 제출하고, 수강생은 직접 다시 제출할 수 있다.
      const timeUp = !!lim && Math.floor((now - st.takeStart) / 1000) >= lim;
      const closed = !st.preview && !!quiz && now >= ms(quiz.end);
      if (timeUp || closed) {
        get().stopTimer();
        get().showToast(timeUp ? '제한 시간이 끝나 자동으로 제출했어요' : '응시 기간이 끝나 자동으로 제출했어요');
        void get().submitQuiz();
        return;
      }
      set({ now: now });
    },
    setAnswer: (qid, v) => {
      const id = get().quizId as string;
      const draft = Object.assign({}, get().draftAns);
      draft[id] = Object.assign({}, draft[id] || {}, { [qid]: v });
      set({ draftAns: draft });
      if (get().attemptId) {
        clearTimeout(tm.draftT);
        tm.draftT = setTimeout(() => { void get().saveDraft(); }, 1000);
      }
    },
    goQ: (i) => {
      set({ qIndex: i });
      if (get().attemptId) void get().saveDraft();
    },
    // 실패해도 조용히 넘어간다(다음 변경·이동·제출 때 다시 보낸다)
    saveDraft: async () => {
      clearTimeout(tm.draftT);
      const st = get();
      if (!st.attemptId || st.preview || st.quizView !== 'take') return;
      const id = st.quizId as string;
      const answers: Answers = Object.assign({}, st.draftAns[id] || {});
      delete answers.__time;
      await api('PUT', quizUrl('/' + encodeURIComponent(id) + '/attempts/' + encodeURIComponent(st.attemptId) + '/draft'), { answers: answers });
    },
    // 실제 응시: 답(객관식은 원래 보기 순서의 인덱스)을 서버로 보내고, 점수·정답은 서버 응답으로만 보여 준다.
    submitQuiz: async () => {
      const st = get();
      const id = st.quizId as string;
      get().stopTimer();
      clearTimeout(tm.draftT);
      if (st.preview) {
        const quiz = st.quizzes.find((z) => z.id === id);
        const lim = quiz ? limitOf(quiz) * 60 : 0;
        let secs = Math.floor((Date.now() - (st.takeStart || Date.now())) / 1000);
        if (lim) secs = Math.min(secs, lim);
        set({ previewAns: Object.assign({}, st.draftAns[id] || {}, { __time: secs }), quizView: 'result', confirmOpen: false, rIndex: 0 });
        return;
      }
      const attemptId = st.attemptId;
      if (!attemptId) return;
      const answers: Answers = Object.assign({}, st.draftAns[id] || {});
      delete answers.__time;
      await quizOnce(async () => {
        const r = await api<QuizSubmitResult & { error?: string }>('PATCH', quizUrl('/' + encodeURIComponent(id) + '/attempts'), { attemptId: attemptId, answers: answers });
        if (!(r.ok && r.data)) {
          set({ confirmOpen: false });
          if (r.status === 404 || r.status === 403) {
            // 응시가 사라졌다(퀴즈 삭제·과정에서 빠짐) — 목록으로
            get().showToast('제출하지 못했어요. 잠시 후 다시 시도해 주세요');
            set({ attemptId: null, quizView: get().quizView === 'take' ? 'list' : get().quizView });
            await get().refreshQuizzes();
          } else {
            // 화면은 그대로 — 직접 다시 제출할 수 있다(마감이 지났으면 서버가 강제 제출한 결과가 돌아온다)
            get().showToast('제출하지 못했어요. 잠시 후 다시 시도해 주세요');
          }
          return;
        }
        const d = r.data;
        const cur = get();
        set({
          quizzes: cur.quizzes.map((z) => (z.id === id ? d.quiz : z)),
          results: Object.assign({}, cur.results, { [id]: d.answers }),
          attempts: Object.assign({}, cur.attempts, { [id]: d.used }),
          graded: Object.assign({}, cur.graded, { [id]: { score: d.score, correct: d.correct } }),
          attemptId: null, confirmOpen: false, rIndex: 0,
          // 제출하고 다른 화면으로 나갔으면 그대로 둔다
          quizView: cur.quizView === 'take' ? 'result' : cur.quizView
        });
      });
    },

    // ---- 퀴즈 관리: 설정 ----
    curQuiz: () => get().quizzes.find((z) => z.id === get().quizId),
    manageQuiz: (id) => { get().stopTimer(); set({ tab: 'quiz', quizView: 'edit', quizId: id, preview: false }); },
    openQuizMeta: (mode) => {
      if (mode === 'edit') {
        const z = get().curQuiz();
        if (!z) return;
        set({ qm: { mode: 'edit', title: z.title, desc: z.desc, start: z.start, end: z.end, limit: String(z.limit), attempts: String(z.attempts), reveal: z.reveal, pass: String(z.pass), showAnswers: z.showAnswers, shuffleQ: z.shuffleQ, shuffleO: z.shuffleO, visible: z.visible } });
      } else {
        // 기본 응시 기간: 오늘 09:00 ~ 6일 뒤 23:59 (원본은 고정 날짜)
        // 기본 응시 기간: 오늘 09:00 ~ 6일 뒤 23:59 (KST)
        const d0 = Date.now();
        const d1 = d0 + 6 * 86_400_000;
        const ymd = kstYmd;
        set({ qm: { mode: 'create', title: '', desc: '', start: ymd(d0) + 'T09:00', end: ymd(d1) + 'T23:59', limit: '10', attempts: '1', reveal: 'instant', pass: '0', showAnswers: true, shuffleQ: false, shuffleO: false, visible: false } });
      }
    },
    qmSet: (p) => set({ qm: Object.assign({}, get().qm, p) as QuizMetaForm }),
    qmError: (qm) => {
      if (qm && qm.start && qm.end && ms(qm.end) <= ms(qm.start)) return '응시 종료는 응시 시작보다 뒤여야 해요.';
      return '';
    },
    qmValid: (qm) => !!(qm && qm.title.trim() && qm.start && qm.end && !get().qmError(qm)),
    saveQuizMeta: async () => {
      const qm = get().qm;
      if (!qm || !get().qmValid(qm)) return;
      const data = {
        title: qm.title.trim(), desc: qm.desc.trim(), start: qm.start, end: qm.end,
        limit: Number(qm.limit), attempts: Number(qm.attempts), reveal: qm.reveal, pass: Number(qm.pass),
        showAnswers: !!qm.showAnswers, shuffleQ: !!qm.shuffleQ, shuffleO: !!qm.shuffleO, visible: !!qm.visible
      };
      const cq = get().curQuiz();
      if (qm.mode !== 'edit' || !cq || !cq.questions.length) data.visible = false;
      await quizOnce(async () => {
        if (qm.mode === 'edit') {
          const r = await quizCall<{ quiz: Quiz }>('PATCH', quizUrl('/' + encodeURIComponent(get().quizId || '')), data);
          if (!r) return;
          replaceQuiz(r.quiz);
          set({ qm: null });
          get().showToast('퀴즈 설정을 저장했어요');
        } else {
          const r = await quizCall<{ quiz: Quiz }>('POST', quizUrl(), data);
          if (!r) return;
          const quizzes = get().quizzes.concat([r.quiz]);
          set({ quizzes: quizzes, qm: null, quizId: r.quiz.id, quizView: 'edit', quizPage: Math.ceil(quizzes.length / QUIZ_PAGE) });
          get().showToast('퀴즈를 만들었어요. 이제 문제를 추가해 보세요');
        }
      });
    },
    setVisible: async (v) => {
      const id = get().quizId || '';
      await quizOnce(async () => {
        const r = await quizCall<{ quiz: Quiz }>('PATCH', quizUrl('/' + encodeURIComponent(id)), { visible: v });
        if (!r) return;
        replaceQuiz(r.quiz);
        get().showToast(v ? '수강생에게 공개했어요' : '비공개로 바꿨어요');
      });
    },

    // ---- 퀴즈 관리: 문제 ----
    blankQ: () => ({ index: -1, type: 'mc', prompt: '', options: ['', '', '', ''], answer: 0, text: '', explain: '', code: '', image: '', imageAlt: '' }),
    openQEdit: (idx) => {
      if (idx < 0) { set({ qe: get().blankQ() }); return; }
      const cz = get().curQuiz();
      const q = cz && cz.questions[idx];
      if (!q) { set({ qe: get().blankQ() }); return; }
      set({ qe: {
        index: idx, type: q.type, prompt: q.prompt,
        options: q.type === 'mc' ? q.options.concat(['', '', '', '']).slice(0, 4) : ['', '', '', ''],
        answer: q.type === 'mc' ? q.answer : 0, text: q.type === 'sa' ? q.answer : '', explain: q.explain || '',
        code: q.code || '', image: q.image || '', imageAlt: q.imageAlt || ''
      } });
    },
    qeSet: (p) => set({ qe: Object.assign({}, get().qe, p) as QuestionForm }),
    qeValid: (qe) => {
      if (!qe || !qe.prompt.trim()) return false;
      if (qe.type === 'sa') return !!qe.text.trim();
      const filled = qe.options.filter((o) => o.trim()).length;
      return filled >= 2 && !!(qe.options[qe.answer] || '').trim();
    },
    // 문제 목록을 통째로 보내고(기존 문제 id 유지, 새 문제는 서버가 id 를 정한다) 응답의 퀴즈로 바꾼다
    saveQ: async (more) => {
      const qe = get().qe;
      if (!qe || !get().qeValid(qe)) return;
      let q: (Omit<QuestionMc, 'id'> | Omit<QuestionSa, 'id'>) & { id?: string };
      if (qe.type === 'sa') {
        q = { type: 'sa', prompt: qe.prompt.trim(), answer: qe.text.trim(), explain: qe.explain.trim(), code: qe.code.replace(/\s+$/, ''), image: qe.image, imageAlt: qe.imageAlt };
      } else {
        const opts: string[] = [];
        let ans = 0;
        qe.options.forEach((o, j) => { if (o.trim()) { if (j === qe.answer) ans = opts.length; opts.push(o.trim()); } });
        q = { type: 'mc', prompt: qe.prompt.trim(), options: opts, answer: ans, explain: qe.explain.trim(), code: qe.code.replace(/\s+$/, ''), image: qe.image, imageAlt: qe.imageAlt };
      }
      const z = get().curQuiz();
      if (!z) return;
      const qs: Array<typeof q> = z.questions.slice();
      if (qe.index >= 0) { q.id = z.questions[qe.index].id; qs[qe.index] = q; } else qs.push(q);
      await quizOnce(async () => {
        const r = await quizCall<{ quiz: Quiz }>('PATCH', quizUrl('/' + encodeURIComponent(z.id)), { questions: qs });
        if (!r) return;
        replaceQuiz(r.quiz);
        set({ qe: more ? get().blankQ() : null });
        get().showToast(qe.index >= 0 ? '문제를 수정했어요' : '문제를 추가했어요');
      });
    },
    deleteQ: async (idx) => {
      const z = get().curQuiz();
      if (!z) return;
      const qs = z.questions.filter((_, j) => j !== idx);
      await quizOnce(async () => {
        // 문제가 없으면 서버가 비공개로 저장한다
        const r = await quizCall<{ quiz: Quiz }>('PATCH', quizUrl('/' + encodeURIComponent(z.id)), { questions: qs });
        if (!r) return;
        replaceQuiz(r.quiz);
        const hid = z.visible && !r.quiz.visible;
        get().showToast(hid ? '문제를 삭제했어요. 문제가 없어 퀴즈를 비공개로 바꿨어요' : '문제를 삭제했어요');
      });
    },
    // renderVals backToList
    backToList: () => get().guardLeave(() => {
      get().stopTimer();
      const fromPreview = get().preview && get().quizView !== 'edit';
      set({ quizView: fromPreview ? 'edit' : 'list', confirmOpen: false, preview: false });
    }),
    // renderVals take.trySubmit — 안 푼 문제가 있으면 확인 창
    trySubmit: () => {
      const st = get();
      const quiz = st.quizzes.find((z) => z.id === st.quizId) || st.quizzes[0];
      if (!quiz) return;
      const ans = st.draftAns[quiz.id] || {};
      const answeredN = quiz.questions.filter((x) => isAnswered(x, ans[x.id])).length;
      if (answeredN < quiz.questions.length) set({ confirmOpen: true });
      else void get().submitQuiz();
    },
    // renderVals ed.removeQuiz
    removeQuiz: (id) => {
      const st = get();
      const ez = st.quizzes.find((z) => z.id === id);
      if (!ez) return;
      // 응시 기록 인원은 quizStats로 구한다 (원본 stats.submitted)
      const submitted = quizStats(ez, st.quizLearners, st.quizSubs[ez.id] || [], nowMs()).submitted;
      get().askThen({
        title: '‘' + ez.title + '’ 퀴즈를 삭제할까요?',
        text: '문제' + (submitted ? '와 수강생 ' + submitted + '명의 응시 기록' : '') + '이 모두 사라지고 되돌릴 수 없어요.',
        run: () => {
          void quizOnce(async () => {
            const r = await quizCall<{ ok: boolean }>('DELETE', quizUrl('/' + encodeURIComponent(ez.id)));
            if (!r) return;
            set({ quizzes: get().quizzes.filter((z) => z.id !== ez.id), quizView: 'list' });
            get().showToast('퀴즈를 삭제했어요');
          });
        }
      });
    },
    // renderVals take.q.onKey — 단답형에서 Enter면 다음 문제
    takeKey: (e) => {
      if (e.key === 'Enter' && !isComposing(e)) {
        e.preventDefault();
        const st = get();
        const quiz = st.quizzes.find((z) => z.id === st.quizId) || st.quizzes[0];
        if (!quiz) return;
        const qi = Math.min(st.qIndex, Math.max(0, quiz.questions.length - 1));
        if (qi < quiz.questions.length - 1) get().goQ(qi + 1);
      }
    },
  };
}
