'use client';

// 셸 담당 모달 묶음: 업로드(1976–2016), 환경 설정(2269–2315), 공용 확인(2430–2445)
// CourseApp이 탭과 상관없이 항상 렌더하고, 열림 여부는 스토어 상태가 정한다.
import UploadModal from './UploadModal';
import PrefsModal from './PrefsModal';
import AskModal from './AskModal';
import FilePreviewModal from './FilePreviewModal';

export default function ShellModals() {
  return (
    <>
      <UploadModal />
      <PrefsModal />
      <AskModal />
      <FilePreviewModal />
    </>
  );
}
