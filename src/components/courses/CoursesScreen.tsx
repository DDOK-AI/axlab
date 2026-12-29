'use client';

// 원본: design/source/Courses.dc.html (CoursesStaff.dc.html = viewerRole 'staff' 래퍼)
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import Link from 'next/link';
import { LICENSES_PATH } from '@/lib/legal';
import {
  meOf, PER_PAGE, STAFF_TEXT, STATE_PILL, STATE_TEXT,
  type CourseListItem, type CourseState, type NewCourseDraft,
} from '@/lib/courses/data';
import { authClient } from '@/lib/auth-client';
import { api } from '@/lib/api';
import type { ViewerRole } from '@/lib/course/store';
import CourseCard, { type CourseCardVals } from './CourseCard';
import NewCourseModal from './NewCourseModal';
import MyInfoModal from '@/components/me/MyInfoModal';
import { PLATFORM_NAME } from '@/lib/brand';

type TabId = 'all' | CourseState;

interface State {
  tab: TabId;
  page: number;
  menuOpen: boolean;
  toast: string;
  courses: CourseListItem[];
  learners: Record<string, number>;
  nc: NewCourseDraft | null;
  info: boolean;
  name: string;
  flash: string;
}

// viewerRole: 계정 종류(강사 계정 = 'staff') — '과정 만들기'·상단 문구에 쓴다. 카드마다의 강사/학습자 문구는 그 과정의 내 역할(role)로 정한다.
export default function CoursesScreen({ viewerRole = 'student', viewerName = '', initialCourses = [], isOwner = false, canEditName = false, anonymous = false, hasPassword = false }: { viewerRole?: ViewerRole; viewerName?: string; initialCourses?: CourseListItem[]; /** 서버 관리자 — 메뉴에 서버 감사 기록 */ isOwner?: boolean; /** 표시 이름을 스스로 바꿀 수 있는 계정 */ canEditName?: boolean; /** PIN 익명 사용자(별명만 바꿀 수 있다) */ anonymous?: boolean; /** 비밀번호가 있는 계정(PIN 익명 사용자는 아님) */ hasPassword?: boolean }) {
  const [s, setS] = useState<State>(() => ({
    tab: 'all', page: 1, menuOpen: false, toast: '', courses: initialCourses.slice(),
    learners: Object.fromEntries(initialCourses.map((c) => [c.id, c.learners])), nc: null, info: false, name: viewerName, flash: '',
  }));
  const creating = useRef(false);
  const setState = useCallback((patch: Partial<State> | ((prev: State) => Partial<State>)) => {
    setS((prev) => ({ ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) }));
  }, []);

  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 원본 componentDidMount / componentWillUnmount — 문서 리스너는 한 번만 달고, 처리는 늘 지금 상태로(useEffectEvent)
  const outside = useEffectEvent((e: PointerEvent) => {
    const t = e.target as Element | null;
    if (s.menuOpen && t && t.closest && !t.closest('.menu, .user-btn')) setState({ menuOpen: false });
  });
  const esc = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === 'Escape' && (s.nc || s.menuOpen)) setState({ nc: null, menuOpen: false });
  });
  useEffect(() => {
    const onDown = (e: PointerEvent) => outside(e);
    const onKey = (e: KeyboardEvent) => esc(e);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      clearTimeout(flashTimer.current);
      clearTimeout(toastTimer.current);
    };
  }, [setState]);

  const toastMsg = (m: string) => {
    clearTimeout(toastTimer.current);
    setState({ toast: m });
    toastTimer.current = setTimeout(() => setState({ toast: '' }), 2400);
  };

  const isStaff = viewerRole === 'staff';
  const LABEL = isStaff ? STAFF_TEXT : STATE_TEXT;
  const tabDefs: { id: TabId; label: string }[] = [
    { id: 'all', label: '전체' },
    { id: 'live', label: LABEL.live },
    { id: 'soon', label: LABEL.soon },
    { id: 'done', label: LABEL.done },
  ];
  const tabs = tabDefs.map((t) => ({
    id: t.id,
    label: t.label,
    count: t.id === 'all' ? s.courses.length : s.courses.filter((c) => c.state === t.id).length,
    on: s.tab === t.id,
    cls: s.tab === t.id ? 'seg-btn is-active' : 'seg-btn',
    set: () => setState({ tab: t.id, page: 1 }),
  }));
  const filtered = s.courses.filter((c) => s.tab === 'all' || c.state === s.tab);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const pg = Math.min(s.page, pageCount);
  const from = (pg - 1) * PER_PAGE;
  const pages: { num: number; cls: string; label: string; current: 'page' | undefined; go: () => void }[] = [];
  for (let i = 1; i <= pageCount; i++) {
    const n = i;
    pages.push({ num: n, cls: n === pg ? 'pg-num is-cur' : 'pg-num', label: n + '페이지', current: n === pg ? 'page' : undefined, go: () => setState({ page: n }) });
  }
  const courses: CourseCardVals[] = filtered.slice(from, from + PER_PAGE).map((c) => {
    const isStaff = c.role !== 'learner';
    const LABEL = isStaff ? STAFF_TEXT : STATE_TEXT;
    return {
    id: c.id,
    title: c.title,
    cardCls: 'ccard' + (c.id === s.flash ? ' is-new' : ''),
    status: LABEL[c.state],
    pillCls: STATE_PILL[c.state],
    period: c.start + ' – ' + c.end,
    meta: '실습 환경 ' + c.ide + ' · ' + (isStaff ? '학습자 ' + (s.learners[c.id] || 0) + '명' : c.teacher + ' 강사'),
    canEnter: isStaff || c.state !== 'soon',
    isUpcoming: !isStaff && c.state === 'soon',
    // 원본: isStaff ? 'MainStaff.dc.html' : 'Main.dc.html' — 역할은 서버가 과정 소속으로 정한다
    href: `/courses/${c.id}/learn`,
    opensAt: c.opensAt || '',
    progressText: isStaff ? (c.state === 'soon' ? '교육 시작 전' : (c.state === 'done' ? '전체 완료' : c.week) + ' · 평균 진도 ' + c.progress + '%') : c.progress + '% · ' + c.week,
    barStyle: { height: '100%', width: c.progress + '%', background: c.state === 'done' ? '#1E7B45' : '#16181D' },
    hasNext: !!c.next, next: c.next,
    hasUnread: c.unread > 0, unread: c.unread,
    enterLabel: isStaff ? (c.state === 'done' ? '교육 기록 보기' : (c.state === 'soon' ? '교육 준비하기' : '들어가기')) : (c.state === 'done' ? '수강 기록 보기' : '들어가기'),
    aria: c.title + ', ' + LABEL[c.state] + ', 과정으로 들어가기',
    };
  });

  const me = meOf(isStaff, s.name);
  const subtitle = isStaff ? '담당 과정 ' + s.courses.length + '개 · 과정에 들어가 수업과 설정을 관리하세요.' : '배정된 과정 ' + s.courses.length + '개 · 들어갈 과정을 선택하세요.';
  const notEmpty = courses.length > 0;
  const empty = courses.length === 0;
  const range = (filtered.length ? (from + 1) + '–' + Math.min(from + PER_PAGE, filtered.length) : 0) + ' / 전체 ' + filtered.length + '개';
  const isFirst = pg <= 1;
  const isLast = pg >= pageCount;
  const prev = () => setState({ page: Math.max(1, pg - 1) });
  const next = () => setState({ page: Math.min(pageCount, pg + 1) });
  const toggleMenu = () => setState((p) => ({ menuOpen: !p.menuOpen }));
  const openSettings = () => setState({ menuOpen: false, info: true });
  const openNew = () => {
    setState({ nc: { title: '', start: '', end: '', ide: 'Jupyter', pin: '' }, menuOpen: false });
    setTimeout(() => { const el = document.getElementById('nc-name'); if (el) el.focus(); }, 40);
  };

  const setNc = (patch: Partial<NewCourseDraft>) => setState((p) => ({ nc: Object.assign({}, p.nc, patch) as NewCourseDraft }));
  const closeNc = () => setState({ nc: null });
  const submitNc = async () => {
    const n = s.nc;
    if (!n || creating.current) return;
    creating.current = true;
    const r = await api<{ course: CourseListItem }>('POST', '/api/courses', { name: n.title.trim(), startDate: n.start, endDate: n.end, ...(n.pin ? { pin: n.pin } : {}) });
    creating.current = false;
    const c = r.data?.course;
    if (!r.ok || !c) {
      toastMsg(r.status === 403 ? '과정은 강사 계정만 만들 수 있어요' : r.status === 409 ? '이미 쓰는 PIN 이에요. 다른 번호를 넣거나 비워 두세요' : '과정을 만들지 못했어요. 잠시 후 다시 시도해 주세요');
      return;
    }
    const id = c.id;
    setState((p) => ({ courses: [c].concat(p.courses), learners: Object.assign({}, p.learners, { [id]: c.learners }), nc: null, tab: 'all', page: 1, flash: id }));
    toastMsg('‘' + c.title + '’ 과정을 만들었어요. 들어가서 과정 설정을 마무리해 주세요');
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setState({ flash: '' }), 4000);
  };

  return (
    <div className="s-courses">
      <div className="page">
        <header className="topbar">
          <div className="topbar-in">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <div className="logo" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7l8-4 8 4-8 4z"></path><path d="M4 12l8 4 8-4"></path><path d="M4 17l8 4 8-4"></path></svg>
              </div>
              <strong style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-.01em', whiteSpace: 'nowrap' }}>{PLATFORM_NAME}</strong>
            </div>
            <div style={{ position: 'relative' }}>
              <button type="button" className="user-btn" onClick={toggleMenu} aria-haspopup="menu" aria-expanded={s.menuOpen} aria-label="내 계정 메뉴">
                <span className="av" aria-hidden="true">{me.init}</span>
                <span className="user-name">{me.name}</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: '#5A606C' }}><path d="m6 9 6 6 6-6"></path></svg>
              </button>
              {s.menuOpen && (
                <div className="menu" role="menu" aria-label="내 계정">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '10px 12px 12px', borderBottom: '1px solid #F1F2F5', marginBottom: 4 }}>
                    <strong style={{ fontSize: 14, fontWeight: 600 }}>{me.name}</strong>
                    <span className="muted" style={{ fontSize: 12 }}>{me.sub}</span>
                  </div>
                  <button type="button" className="menu-item" role="menuitem" onClick={openSettings}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"></circle><path d="M4 21a8 8 0 0 1 16 0"></path></svg>
                    내 정보
                  </button>
                  {/* 원본에 없음 — 오픈소스 라이선스(docs/design-notes.md) */}
                  <Link className="menu-item" role="menuitem" href={LICENSES_PATH} prefetch={false}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5M9 13h6M9 17h6"></path></svg>
                    오픈소스 라이선스
                  </Link>
                  {/* 원본에 없음 — 서버 감사 기록(서버 관리자만, docs/design-notes.md "v1 과정 기능") */}
                  {isOwner && (
                    <Link className="menu-item" role="menuitem" href="/admin/audit" prefetch={false}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"></path><path d="M9 12h6M9 15h4"></path></svg>
                      서버 감사 기록
                    </Link>
                  )}
                  <Link className="menu-item" role="menuitem" href="/login" prefetch={false} onClick={async (e) => { e.preventDefault(); await authClient.signOut().catch(() => {}); window.location.href = '/login'; }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4"></path></svg>
                    로그아웃
                  </Link>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="main">
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>내 과정</h1>
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>{subtitle}</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', maxWidth: '100%' }}>
              <div className="seg" role="group" aria-label="과정 상태로 거르기">
                {tabs.map((t) => (
                  <button key={t.id} type="button" className={t.cls} onClick={t.set} aria-pressed={t.on}>{t.label} <span className="seg-count">{t.count}</span></button>
                ))}
              </div>
              {isStaff && (
                <button type="button" className="btn btn-primary" onClick={openNew}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>
                  과정 만들기
                </button>
              )}
            </div>
          </div>

          {notEmpty && (
            <>
              <div className="cgrid">
                {courses.map((c) => <CourseCard key={c.id} c={c} />)}
              </div>
              <nav className="pagi" aria-label="과정 페이지">
                <span className="muted" style={{ fontSize: 13 }}>{range}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <button type="button" className="pg-arrow" onClick={prev} disabled={isFirst} aria-label="이전 페이지">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>
                  </button>
                  {pages.map((p) => (
                    <button key={p.num} type="button" className={p.cls} onClick={p.go} aria-label={p.label} aria-current={p.current}>{p.num}</button>
                  ))}
                  <button type="button" className="pg-arrow" onClick={next} disabled={isLast} aria-label="다음 페이지">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"></path></svg>
                  </button>
                </div>
              </nav>
            </>
          )}
          {empty && (
            <div className="empty">
              <strong style={{ fontSize: 15, fontWeight: 600 }}>해당하는 과정이 없어요</strong>
              <span className="muted" style={{ fontSize: 13 }}>배정된 과정이 보이지 않으면 담당 강사에게 문의해 주세요.</span>
            </div>
          )}
        </main>
        {s.nc && (
          <NewCourseModal nc={s.nc} courses={s.courses} setNc={setNc} close={closeNc} submit={submitNc} />
        )}
        {s.info && (
          <MyInfoModal name={s.name} canEditName={canEditName} anonymous={anonymous} hasPassword={hasPassword} close={() => setState({ info: false })} renamed={(n) => setState({ name: n })} toast={toastMsg} />
        )}
        {!!s.toast && (
          <div className="toast" role="status">{s.toast}</div>
        )}
      </div>
    </div>
  );
}
