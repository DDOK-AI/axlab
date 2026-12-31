'use client';

// 원본: Main.dc.html 학습 (607–659행) — 강의교안 | 분할선 | 실습 환경
import { selectModeEff } from '@/lib/course/store';
import { useCourse } from '@/lib/course/CourseStoreContext';
import SlidesPane from './SlidesPane';
import IdePane from './IdePane';

export default function LearnView() {
  const modeEff = useCourse(selectModeEff);
  const split = useCourse((s) => s.split);
  const dragging = useCourse((s) => s.dragging);
  const startDrag = useCourse((s) => s.startDrag);
  const dividerKey = useCourse((s) => s.dividerKey);
  const patch = useCourse((s) => s.patch);

  const isSplit = modeEff === 'split';
  const showSlides = modeEff !== 'practice';
  const showIde = modeEff !== 'slides';
  const slideStyle = isSplit ? { flex: split + ' 1 0', minWidth: 0 } : { flex: '1 1 0', minWidth: 0 };
  const ideStyle = isSplit ? { flex: (100 - split) + ' 1 0', minWidth: 0 } : { flex: '1 1 0', minWidth: 0 };
  const dividerCls = dragging ? 'divider is-drag' : 'divider';
  // 스토어로 올릴 후보: resetSplit
  const resetSplit = () => patch({ split: 50 });

  // 실습 환경 iframe 주소: 지금은 서버 환경변수(LAB_IFRAME_URL), 나중엔 과정·수강생별 파드 URL.
  // 비어 있으면 원본 자리표시 상자를 그대로 보여 준다.
  // 과정 설정에서 편집기를 바꾸면(ideOverride) 그 편집기 주소를 쓴다
  const iframeUrl = useCourse((s) => s.props.labUrls?.[s.ide()]);

  return (
    <div className="split-row">
      {showSlides && <SlidesPane style={slideStyle} />}

      {isSplit && (
        <div className={dividerCls} role="separator" tabIndex={0} aria-orientation="vertical" aria-label="교안과 실습 화면 너비 조절" aria-valuemin={25} aria-valuemax={75} aria-valuenow={split} onPointerDown={startDrag} onKeyDown={dividerKey} onDoubleClick={resetSplit}></div>
      )}

      {/* 실습 환경 (iframe 자리: 과정별 Jupyter 또는 VS Code 하나) */}
      {showIde && <IdePane style={ideStyle} iframeUrl={iframeUrl} />}
    </div>
  );
}
