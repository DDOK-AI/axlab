'use client';

// 원본: Main.dc.html 사이드바 (457–574행) + renderVals nav/unreadTotal/me-menu
import Link from 'next/link';
import { LICENSES_PATH } from '@/lib/legal';
import type { Tab } from '@/lib/tabs';
import { authClient } from '@/lib/auth-client';
import { selectTabEff } from '@/lib/course/store';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import { PLATFORM_NAME } from '@/lib/brand';

interface NavItem {
  cls: string;
  go: () => void;
  current: 'page' | undefined;
}

export default function Sidebar() {
  const store = useCourseStore();
  const navOpen = useCourse((s) => s.navOpen);
  const meMenu = useCourse((s) => s.meMenu);
  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');
  const F = useCourse((s) => s.features);
  const tabEff = useCourse(selectTabEff);
  const channels = useCourse((s) => s.channels);
  const dms = useCourse((s) => s.dms);
  const visited = useCourse((s) => s.visited);
  const toggleNav = useCourse((s) => s.toggleNav);
  const goTab = useCourse((s) => s.goTab);
  const openHelp = useCourse((s) => s.openHelp);
  const patch = useCourse((s) => s.patch);

  // renderVals: 내비게이션
  const tabOn: Record<Tab, boolean> = { learn: F.slides || F.practice, quiz: F.quiz, files: F.files, chat: F.chat, tutor: F.tutor, seats: isStaff, settings: isStaff };
  const nav = {} as Record<Tab, NavItem>;
  (['learn', 'quiz', 'files', 'chat', 'tutor', 'seats', 'settings'] as Tab[]).forEach((t) => {
    nav[t] = {
      cls: (tabEff === t ? 'nav-item is-active' : 'nav-item') + (tabOn[t] ? '' : ' is-off'),
      go: () => goTab(t),
      current: tabEff === t ? 'page' : undefined
    };
  });
  const unreadTotal = channels.concat(dms).reduce((n, c) => n + (visited[c.id] ? 0 : c.unread), 0);
  const hasUnread = unreadTotal > 0;
  const railDot = !navOpen && unreadTotal > 0;
  const chatNavLabel = unreadTotal > 0 ? '소통, 읽지 않은 메시지 ' + unreadTotal + '개' : '소통';
  const navToggleLabel = navOpen ? '사이드바 접기' : '사이드바 펼치기';
  const sideCls = navOpen ? 'side' : 'side is-rail';
  const me = useCourse((s) => s.me);
  const meName = me.name;
  const meInit = me.init;
  const roleLabel = isStaff ? '강사' : '학습자';
  // 원본 coursesHref: CoursesStaff.dc.html / Courses.dc.html → /courses
  const coursesHref = '/courses';
  const coursesLabel = '내 과정 목록';

  // 스토어로 올릴 후보: toggleMeMenu, openPrefs
  const toggleMeMenu = () => patch({ meMenu: !store.getState().meMenu });
  const openPrefs = () => patch({ meMenu: false, prefsOpen: true });

  return (
    <aside className={sideCls} aria-label="주 메뉴">
      <div className="side-top">
        <div className="brand">
          <div className="logo" role="img" aria-label={PLATFORM_NAME + ' 로고'}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7l8-4 8 4-8 4z"></path><path d="M4 12l8 4 8-4"></path><path d="M4 17l8 4 8-4"></path></svg>
          </div>
          {navOpen && (
            <strong style={{ fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{PLATFORM_NAME}</strong>
          )}
        </div>
        <button type="button" className="fold-btn" onClick={toggleNav} aria-label={navToggleLabel} aria-expanded={navOpen} title={navToggleLabel}>
          <span className="fold-ico"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg></span>
        </button>
      </div>

      <nav className="side-nav" aria-label="메뉴" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <button type="button" className={nav.learn.cls} onClick={nav.learn.go} aria-current={nav.learn.current} aria-label="학습" title="학습">
          <span className="nav-ico"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 5h6a4 4 0 0 1 4 4v11a3 3 0 0 0-3-3H2z"></path><path d="M22 5h-6a4 4 0 0 0-4 4v11a3 3 0 0 1 3-3h7z"></path></svg></span>
          {navOpen && <span>학습</span>}
        </button>
        <button type="button" className={nav.quiz.cls} onClick={nav.quiz.go} aria-current={nav.quiz.current} aria-label="평가" title="평가">
          <span className="nav-ico"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><path d="m8 12 3 3 5-6"></path></svg></span>
          {navOpen && <span>평가</span>}
        </button>
        <button type="button" className={nav.files.cls} onClick={nav.files.go} aria-current={nav.files.current} aria-label="자료" title="자료">
          <span className="nav-ico"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg></span>
          {navOpen && <span>자료</span>}
        </button>
        <button type="button" className={nav.chat.cls} onClick={nav.chat.go} aria-current={nav.chat.current} aria-label={chatNavLabel} title="소통">
          <span className="nav-ico">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path></svg>
            {railDot && <span className="nav-dot" aria-hidden="true"></span>}
          </span>
          {navOpen && (
            <>
              <span>소통</span>
              {hasUnread && <span className="count" aria-hidden="true">{unreadTotal}</span>}
            </>
          )}
        </button>
        <button type="button" className={nav.tutor.cls} onClick={nav.tutor.go} aria-current={nav.tutor.current} aria-label="AI 튜터" title="AI 튜터">
          <span className="nav-ico"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"></path><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"></path></svg></span>
          {navOpen && <span>AI 튜터</span>}
        </button>
        {isStaff && (
          <>
            <div style={{ height: 1, background: '#F1F2F5', margin: '6px 4px' }}></div>
            {/* 자리(원본에 없음 — docs/design-notes.md): 교육생 PC 자리 대시보드 */}
            <button type="button" className={nav.seats.cls} onClick={nav.seats.go} aria-current={nav.seats.current} aria-label="자리" title="자리">
              <span className="nav-ico"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M8 20h8M12 16v4"></path></svg></span>
              {navOpen && <span>자리</span>}
            </button>
            <button type="button" className={nav.settings.cls} onClick={nav.settings.go} aria-current={nav.settings.current} aria-label="과정 설정" title="과정 설정">
              <span className="nav-ico"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"></path><circle cx="15" cy="6" r="2"></circle><circle cx="9" cy="12" r="2"></circle><circle cx="17" cy="18" r="2"></circle></svg></span>
              {navOpen && <span>과정 설정</span>}
            </button>
          </>
        )}
      </nav>

      <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ position: 'relative' }}>
          <div className="me-row">
            {/* 메뉴를 접어도 누구로 로그인했는지 보이게(공용 PC·세션 바뀜 알아채기) */}
            <div className="av av-me sm" role="img" aria-label={`${meName}(으)로 로그인됨`} title={`${meName}(으)로 로그인됨`}>{meInit}</div>
            {navOpen && (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', lineHeight: 1.3, minWidth: 0, whiteSpace: 'nowrap' }}>
                <strong style={{ fontSize: 13, fontWeight: 600 }}>{meName}</strong>
                <span style={{ fontSize: 12 }} className="muted">{roleLabel}</span>
              </div>
            )}
            <button type="button" className="icon-btn tip me-trigger" data-tip="설정" style={{ width: 36, height: 36 }} onClick={toggleMeMenu} aria-label="설정" aria-haspopup="menu" aria-expanded={meMenu}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
            </button>
          </div>
          {meMenu && (
            <div className="dropdown me-menu" role="menu" aria-label="설정 메뉴">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px 12px', borderBottom: '1px solid #F1F2F5', marginBottom: 4 }}>
                <div className="av av-me" aria-hidden="true">{meInit}</div>
                <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.35, minWidth: 0 }}>
                  <strong style={{ fontSize: 14, fontWeight: 600 }}>{meName}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>{roleLabel} · {PLATFORM_NAME}</span>
                </div>
              </div>
              <Link className="menu-item" role="menuitem" href={coursesHref} prefetch={false}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"></rect><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"></rect><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"></rect><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"></rect></svg>
                {coursesLabel}
              </Link>
              <button type="button" className="menu-item" role="menuitem" onClick={openPrefs}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"></path><circle cx="16" cy="6" r="2"></circle><circle cx="10" cy="12" r="2"></circle><circle cx="18" cy="18" r="2"></circle></svg>
                환경 설정
              </button>
              <button type="button" className="menu-item" role="menuitem" onClick={openHelp}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.2M12 17h.01"></path></svg>
                도움말
              </button>
              {/* 원본에 없음 — 오픈소스 라이선스(docs/design-notes.md) */}
              <Link className="menu-item" role="menuitem" href={LICENSES_PATH} prefetch={false}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5M9 13h6M9 17h6"></path></svg>
                오픈소스 라이선스
              </Link>
              <div style={{ height: 1, background: '#F1F2F5', margin: '4px 0' }}></div>
              {/* 원본 href="Login.dc.html" → /login (역할 쿠키를 지우고 이동) */}
              <Link className="menu-item" role="menuitem" href="/login" prefetch={false} onClick={async (e) => { e.preventDefault(); await authClient.signOut().catch(() => {}); window.location.href = '/login'; }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4"></path></svg>
                로그아웃
              </Link>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
