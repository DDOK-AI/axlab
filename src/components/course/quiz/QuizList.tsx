'use client';

// 원본: Main.dc.html 661–725 (퀴즈 목록) + renderVals quizzes·quizPages·quizSummary
import type { CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { QUIZ_PAGE, nowMs, fmtDT, quizInfo, quizStats, retryLabel, retryReason, staffPill, staffStatus } from '@/lib/course/data';
import type { Quiz } from '@/lib/course/types';
import { PencilIcon, PlusIcon } from './parts';

interface Card {
  id: string;
  title: string;
  period: string;
  info: string;
  status: string;
  pillCls: string;
  isDone: boolean;
  showBar: boolean;
  hasStat: boolean;
  statText: string;
  hasAct: boolean;
  act: (() => void) | null;
  actLabel: string;
  actCls: string;
  hasDis: boolean;
  disLabel: string;
  cardCls: string;
  scoreBar: CSSProperties;
  hasRetry: boolean;
  hasPreview: boolean;
  retryOff: boolean;
  retryTip: string;
  retryLabel: string;
  canManage: boolean;
  manageLabel: string;
}

export default function QuizList() {
  const { quizzes: all, results, attempts, graded, quizPage, isStaff } = useCourse(useShallow((s) => ({
    quizzes: s.quizzes, results: s.results, attempts: s.attempts, graded: s.graded, quizPage: s.quizPage, isStaff: s.props.viewerRole === 'staff'
  })));
  const learners = useCourse((s) => s.quizLearners);
  const subs = useCourse((s) => s.quizSubs);
  const viewResult = useCourse((s) => s.viewResult);
  // 퀴즈 관리(만들기·관리·미리 풀어보기·응시 현황)는 서버가 관리 자료를 보낸 사람만 — 강사·퀴즈 관리 권한 보조강사
  const mgr = useCourse((s) => s.props.viewerRole === 'staff' && s.quizManage);
  const patch = useCourse((s) => s.patch);
  const startQuiz = useCourse((s) => s.startQuiz);
  const manageQuiz = useCourse((s) => s.manageQuiz);
  const openQuizMeta = useCourse((s) => s.openQuizMeta);

  const quizzes: Card[] = all.filter((z) => isStaff || (z.visible && z.questions.length > 0)).map((z: Quiz) => {
    const k = quizInfo(z, results, attempts, isStaff ? undefined : graded);
    let act: (() => void) | null = null;
    let actLabel = '';
    let actCls = 'btn';
    let dis = '';
    const zs = mgr ? quizStats(z, learners, subs[z.id] || [], nowMs()) : null;
    if (isStaff) {
      if (mgr) {
        act = () => manageQuiz(z.id);
        actLabel = k.n === 0 ? '문제 추가' : '관리';
        actCls = k.n === 0 ? 'btn btn-primary' : 'btn';
      }
    } else if (!z.visible || k.n === 0) {
      act = () => manageQuiz(z.id);
      actLabel = k.n === 0 ? '문제 추가' : '관리';
      actCls = k.n === 0 ? 'btn btn-primary' : 'btn';
    } else if (k.canTry && !k.done) {
      act = () => startQuiz(z.id, false);
      actLabel = '응시하기';
      actCls = 'btn btn-primary';
    } else if (k.done) {
      // 응시한 퀴즈: 결과 보기 + 재응시(허용될 때만 활성)
    } else if (k.before) {
      dis = fmtDT(z.start) + ' 시작';
    } else if (k.after && !k.done) {
      dis = '응시 기간 종료';
    }
    return {
      id: z.id,
      title: z.title,
      period: '응시 ' + fmtDT(z.start) + ' – ' + fmtDT(z.end),
      info: (z.limit ? z.limit + '분' : '시간 제한 없음') + ' · ' + k.n + '문제 · ' + (z.attempts ? z.attempts + '회 응시' : '응시 횟수 제한 없음'),
      status: isStaff ? staffStatus(z, k) : k.status, pillCls: isStaff ? staffPill(z, k) : k.pill,
      isDone: !isStaff && k.done, showBar: isStaff ? !!zs && zs.submitted > 0 : (k.done && k.reveal),
      hasStat: mgr && k.n > 0 && !k.before && z.visible, statText: zs ? '응시 ' + zs.submitted + ' / ' + zs.total + '명 · 평균 ' + zs.avgText : '',
      hasAct: !!act, act: act, actLabel: actLabel, actCls: actCls,
      hasDis: !!dis, disLabel: dis,
      cardCls: (!z.visible || k.n === 0 || k.before || (k.after && !k.done)) ? 'qcard is-locked' : 'qcard',
      scoreBar: isStaff
        ? { height: '100%', width: (zs && zs.total ? Math.round(zs.submitted / zs.total * 100) : 0) + '%', background: '#16181D' }
        : { height: '100%', width: (k.n ? Math.round((k.sc / k.n) * 100) : 0) + '%', background: '#1E7B45' },
      hasRetry: !isStaff && k.done && z.visible && k.n > 0,
      hasPreview: mgr && k.n > 0,
      retryOff: !k.canTry,
      retryTip: retryReason(z, k), retryLabel: k.canTry ? '재응시' : retryLabel(z, k),
      canManage: false,
      manageLabel: z.title + ' 관리'
    };
  });
  const doneCount = all.filter((z) => results[z.id]).length;
  const openCount = all.filter((z) => z.visible && z.questions.length).length;
  const qPages = Math.max(1, Math.ceil(quizzes.length / QUIZ_PAGE));
  const qp = Math.min(quizPage, qPages);
  const qFrom = (qp - 1) * QUIZ_PAGE;
  const quizzesPaged = quizzes.slice(qFrom, qFrom + QUIZ_PAGE);
  const quizPages: number[] = [];
  for (let i = 1; i <= qPages; i++) quizPages.push(i);

  const quizSummary = isStaff ? '퀴즈 ' + all.length + '개 · 공개 ' + openCount + '개' : '응시 완료 ' + doneCount + ' / ' + openCount;
  // 비어 있으면 '0 / 전체 0개' (과정 목록 화면의 표기와 같게)
  const quizRange = (quizzes.length ? (qFrom + 1) + '–' + Math.min(qFrom + QUIZ_PAGE, quizzes.length) : 0) + ' / 전체 ' + quizzes.length + '개';
  const noQuiz = quizzes.length === 0;
  const view = (id: string) => viewResult(id);

  return (
    <div style={{ padding: '32px 20px 56px', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 1200, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
            <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>평가</h2>
            <span style={{ fontSize: 13 }} className="muted">{quizSummary}</span>
          </div>
          {mgr && (
            <button type="button" className="btn btn-primary" onClick={() => openQuizMeta('create')}>
              <PlusIcon />
              퀴즈 추가
            </button>
          )}
        </div>
        {noQuiz && (
          // 원본에 없는 빈 상태 — 원본 .empty 스타일을 쓴다
          <div className="empty">
            <strong style={{ fontSize: 15, fontWeight: 600 }}>아직 퀴즈가 없어요</strong>
            <span className="muted" style={{ fontSize: 13 }}>{mgr ? '퀴즈 추가를 눌러 첫 퀴즈를 만들어 보세요.' : '강사가 퀴즈를 공개하면 여기에 보여요.'}</span>
          </div>
        )}
        <div className="qgrid">
          {quizzesPaged.map((z) => (
            <article key={z.id} className={z.cardCls}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className={z.pillCls}>{z.status}</span>
                {z.canManage && (
                  <button type="button" className="icon-btn" style={{ width: 32, height: 32, margin: '-6px -8px -6px 0' }} onClick={() => manageQuiz(z.id)} aria-label={z.manageLabel} title="퀴즈 관리">
                    <PencilIcon />
                  </button>
                )}
              </div>
              <h3 className="qcard-title">{z.title}</h3>
              <div className="muted" style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 13 }}>
                <span>{z.period}</span>
                <span>{z.info}</span>
                {z.hasStat && <span style={{ color: '#16181D', fontWeight: 500 }}>{z.statText}</span>}
              </div>
              {z.showBar && (
                <div className="bar" style={{ marginTop: 4 }} aria-hidden="true"><div style={z.scoreBar}></div></div>
              )}
              <div style={{ marginTop: 'auto', paddingTop: 12, display: 'flex', gap: 8 }}>
                {z.isDone && (
                  <button type="button" className="btn" style={{ flex: 1 }} onClick={() => view(z.id)}>결과 보기</button>
                )}
                {z.hasRetry && (
                  <button type="button" className="btn tip" style={{ flex: 1 }} data-tip={z.retryTip} aria-label={z.retryTip} onClick={() => startQuiz(z.id, false)} disabled={z.retryOff}>{z.retryLabel}</button>
                )}
                {z.hasPreview && (
                  <button type="button" className="btn" style={{ flex: 1 }} onClick={() => startQuiz(z.id, true)}>미리 풀어보기</button>
                )}
                {z.hasAct && (
                  <button type="button" className={z.actCls} style={{ flex: 1 }} onClick={z.act || undefined}>{z.actLabel}</button>
                )}
                {z.hasDis && (
                  <button type="button" className="btn" style={{ flex: 1 }} disabled={true}>{z.disLabel}</button>
                )}
              </div>
            </article>
          ))}
        </div>
        <nav className="pagi" aria-label="퀴즈 페이지">
          <span className="muted" style={{ fontSize: 13 }}>{quizRange}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button type="button" className="icon-btn" style={{ width: 36, height: 36 }} onClick={() => patch({ quizPage: Math.max(1, qp - 1) })} disabled={qp <= 1} aria-label="이전 페이지">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>
            </button>
            {quizPages.map((n) => (
              <button key={n} type="button" className={n === qp ? 'pg-num is-cur' : 'pg-num'} onClick={() => patch({ quizPage: n })} aria-label={n + '페이지'} aria-current={n === qp ? 'page' : undefined}>{n}</button>
            ))}
            <button type="button" className="icon-btn" style={{ width: 36, height: 36 }} onClick={() => patch({ quizPage: Math.min(qPages, qp + 1) })} disabled={qp >= qPages} aria-label="다음 페이지">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"></path></svg>
            </button>
          </div>
        </nav>
      </div>
    </div>
  );
}
