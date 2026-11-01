'use client';

// 원본: design/source/Main.dc.html — 루트(455행) + 본문(main) + 최상위 모달·토스트
import { useEffect, useState } from 'react';
import type { Tab } from '@/lib/tabs';
import type { Assist, ChatInit, CsSlide, FilesView as FilesList, Ide, QuizListView, Student } from '@/lib/course/types';
import type { MyLab, SeatDto } from '@/lib/seats';
import type { EnvItemDto, MaterialsDto, PracticeDto } from '@/lib/course/actions/settings';
import { createCourseStore, selectTabEff, type CourseInit, type LabBackend, type PdfRatio, type SplitRatio, type ViewerRole } from '@/lib/course/store';
import { CourseStoreProvider, useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import Sidebar from './shell/Sidebar';
import Header from './shell/Header';
import Toast from './shell/Toast';
import ShellModals from './shell/ShellModals';
import LearnView from './learn/LearnView';
import FilesView from './files/FilesView';
import TutorView from './tutor/TutorView';
import TutorFab from './tutor/TutorFab';
import QuizView from './quiz/QuizView';
import QuizModals from './quiz/QuizModals';
import ChatView from './chat/ChatView';
import ChatModals from './chat/ChatModals';
import SettingsView from './settings/SettingsView';
import SettingsModals from './settings/SettingsModals';
import SeatsView from './seats/SeatsView';

export interface CourseAppProps {
  courseId: string;
  initialTab: Tab;
  viewerRole: ViewerRole;
  /** 세션 쿠키의 표시 이름 */
  viewerName?: string;
  /** 표시 이름을 스스로 바꿀 수 있는지(강사·보조강사 본인 계정) */
  canEditName?: boolean;
  canViewAudit?: boolean;
  /** 서버에서 읽은 과정(이름·기간·기능·입장 설정) — 스토어 초기값 */
  course?: CourseInit;
  /** 서버 명단(강사·students 권한 보조강사에게만, 비밀번호 없음) */
  members?: { students: Student[]; assists: Assist[] };
  /** 서버 퀴즈 목록(학습자에게는 공개 조건일 때만 정답) */
  quiz?: QuizListView;
  /** 서버 자료 목록(학습자는 남의 과제 제출 파일 없이) */
  files?: FilesList;
  /** 과정 교안 PDF */
  slide?: CsSlide | null;
  /** 소통 첫 값(사람·채널·내 권한) — 메시지는 소켓으로 */
  chat?: ChatInit;
  // 원본 data-props
  courseIde?: Ide;
  splitRatio?: SplitRatio;
  sidebarOpen?: boolean;
  pdfRatio?: PdfRatio;
  labUrls?: Partial<Record<Ide, string>>;
  /** 실습 방식('url' = labUrls, 'client' = 교육생 PC client) */
  labBackend?: LabBackend;
  /** 내 착석(이 과정) */
  myLab?: MyLab | null;
  /** 자리 대시보드 첫 값(강사·보조강사에게만) */
  seats?: SeatDto[];
  /** 과정 환경 변수 이름·값 있음(강사에게만) */
  env?: EnvItemDto[];
  /** 실습 패키지 설정(강사·보조강사) */
  practice?: PracticeDto;
  materials?: MaterialsDto | null;
  /** 과정 설정을 저장할 수 있는지(강사만) */
  canEditCourse?: boolean;
}

export default function CourseApp({ courseId, initialTab, viewerRole, viewerName, canEditName, canViewAudit, course, members, quiz, files, slide, chat, courseIde, splitRatio, sidebarOpen, pdfRatio, labUrls, labBackend, myLab, seats, env, practice, materials, canEditCourse }: CourseAppProps) {
  // 마운트할 때 한 번만 만든다
  const [store] = useState(() => createCourseStore({ viewerRole, viewerName, canEditName, canViewAudit, initialTab, courseId, course, members, quiz, files, slide, chat, courseIde, splitRatio, sidebarOpen, pdfRatio, labUrls, labBackend, myLab, seats, env, practice, materials, canEditCourse }));
  return (
    <CourseStoreProvider store={store}>
      <CourseShell courseId={courseId} />
    </CourseStoreProvider>
  );
}

function CourseShell({ courseId }: { courseId: string }) {
  const store = useCourseStore();
  const tab = useCourse((s) => s.tab);
  const tabEff = useCourse(selectTabEff);
  const dragging = useCourse((s) => s.dragging);
  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');

  // 원본 componentDidMount / componentWillUnmount: 바깥 클릭·Esc 리스너, 타이머 정리
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t) store.getState().onOutsidePointer(t);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      store.getState().onEscape();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', esc);
    // 소통 소켓 — dispose 가 닫는다
    store.getState().connectChat();
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', esc);
      store.getState().dispose();
    };
  }, [store]);

  // 탭 상태 → URL (replaceState라 리마운트되지 않는다)
  useEffect(() => {
    const path = '/courses/' + encodeURIComponent(courseId) + '/' + tab;
    if (window.location.pathname !== path) window.history.replaceState(window.history.state, '', path);
  }, [courseId, tab]);

  const rootCls = dragging ? 'app is-dragging' : 'app';

  return (
    // 스코프 래퍼: main.css 선택자가 `.s-main .app`처럼 자손 선택자라 루트와 한 요소에 같이 달 수 없다
    <div className="s-main">
      <div className={rootCls} style={{ height: '100vh', minHeight: 640, display: 'flex', background: '#F6F7F9', overflow: 'hidden' }}>
        <Sidebar />

        {/* 본문 */}
        <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <Header />
          <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            {tabEff === 'learn' && <LearnView />}
            {tabEff === 'quiz' && <QuizView />}
            {tabEff === 'files' && <FilesView />}
            {tabEff === 'chat' && <ChatView />}
            {tabEff === 'tutor' && <TutorView />}
            {isStaff && tabEff === 'seats' && <SeatsView />}
            {isStaff && tabEff === 'settings' && <SettingsView />}
          </div>
        </main>

        <TutorFab />
        <ChatModals />
        <QuizModals />
        <SettingsModals />
        {/* 업로드·환경 설정·공용 확인 모달 — 확인 모달이 다른 모달 위에 오도록 뒤에 둔다 */}
        <ShellModals />
        <Toast />
      </div>
    </div>
  );
}
