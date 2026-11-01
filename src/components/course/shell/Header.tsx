'use client';

// 원본: Main.dc.html 단일 헤더 (579–605행) + renderVals titles/modes
import type { Tab } from '@/lib/tabs';
import { selectModeEff, selectTabEff, type LearnMode } from '@/lib/course/store';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';

const TITLES: Record<Tab, string> = { learn: '학습', quiz: '평가', files: '자료', chat: '소통', tutor: 'AI 튜터', seats: '자리', settings: '과정 설정' };

export default function Header() {
  const store = useCourseStore();
  const tabEff = useCourse(selectTabEff);
  const modeEff = useCourse(selectModeEff);
  const F = useCourse((s) => s.features);
  const courseName = useCourse((s) => s.courseName);
  const meMenu = useCourse((s) => s.meMenu);
  const setMode = useCourse((s) => s.setMode);
  const patch = useCourse((s) => s.patch);

  const pageTitle = TITLES[tabEff];
  const titleCls = tabEff === 'learn' ? 'sr' : '';
  const isLearn = tabEff === 'learn';
  const meInit = useCourse((s) => s.me.init);

  // renderVals: 학습 모드
  const modes = {} as Record<LearnMode, { cls: string; pressed: boolean; set: () => void }>;
  (['practice', 'slides', 'split'] as LearnMode[]).forEach((m) => {
    const mOn = m === 'practice' ? F.practice : (m === 'slides' ? F.slides : F.slides && F.practice);
    modes[m] = { cls: (modeEff === m ? 'seg-btn is-active' : 'seg-btn') + (mOn ? '' : ' is-off'), pressed: modeEff === m, set: () => setMode(m) };
  });

  // 스토어로 올릴 후보: toggleMeMenu (Sidebar와 같은 동작)
  const toggleMeMenu = () => patch({ meMenu: !store.getState().meMenu });

  return (
    <header style={{ flex: 'none', minHeight: 52, display: 'flex', alignItems: 'center', gap: 12, padding: '6px 10px 6px 16px', background: '#FFFFFF', borderBottom: '1px solid #E6E8EC', flexWrap: 'wrap' }}>
      <h1 className={titleCls} style={{ margin: 0, fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, maxWidth: 280 }}>{pageTitle}</h1>

      {isLearn && (
        <div className="seg" role="group" aria-label="보기 모드">
          <button type="button" className={modes.practice.cls} onClick={modes.practice.set} aria-pressed={modes.practice.pressed}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m8 8-4 4 4 4M16 8l4 4-4 4"></path></svg>
            실습
          </button>
          <button type="button" className={modes.slides.cls} onClick={modes.slides.set} aria-pressed={modes.slides.pressed}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M12 16v4M8 20h8"></path></svg>
            강의교안
          </button>
          <button type="button" className={modes.split.cls} onClick={modes.split.set} aria-pressed={modes.split.pressed}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M12 4v16"></path></svg>
            같이보기
          </button>
        </div>
      )}

      <div style={{ flex: 1 }}></div>
      <span className="hdr-course" style={{ fontSize: 13, fontWeight: 500, color: '#454B57', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 320, paddingRight: 6 }}>{courseName}</span>
      <button type="button" className="icon-btn me-trigger m-only" onClick={toggleMeMenu} aria-label="설정" aria-haspopup="menu" aria-expanded={meMenu}>
        <span className="av av-me" aria-hidden="true" style={{ width: 28, height: 28, fontSize: 12 }}>{meInit}</span>
      </button>
    </header>
  );
}
