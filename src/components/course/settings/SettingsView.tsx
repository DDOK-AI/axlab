'use client';

// 과정 설정 (강사 전용) — 원본 Main.dc.html 1360–1828
import { useCourse } from '@/lib/course/CourseStoreContext';
import type { CsGroupId, CsTab } from '@/lib/course/types';
import BasicSection from './BasicSection';
import EntrySection from './EntrySection';
import FeaturesSection from './FeaturesSection';
import ContentSection from './ContentSection';
import EnvSection from './EnvSection';
import KeysSection from './KeysSection';
import AiSection from './AiSection';
import LogsSection from './LogsSection';
import AssistSection from './AssistSection';
import StudentsSection from './StudentsSection';
import AuditSection from './AuditSection';

// renderVals CS_GROUPS
const CS_GROUPS: { id: CsGroupId; label: string; tabs: CsTab[] }[] = [
  { id: 'general', label: '기본 설정', tabs: ['basic', 'entry', 'features'] },
  { id: 'tools', label: '학습 도구', tabs: ['content', 'env'] },
  { id: 'keys', label: '관리 키', tabs: ['keys'] },
  { id: 'tutor', label: 'AI 튜터', tabs: ['ai', 'logs'] },
  { id: 'people', label: '구성원', tabs: ['assist', 'students'] },
  { id: 'audit', label: '감사 기록', tabs: ['audit'] }
];

export default function SettingsView() {
  const csTab = useCourse((s) => s.csTab);
  const assistN = useCourse((s) => s.csAssist.length);
  const studentN = useCourse((s) => s.csStudents.length);
  const patch = useCourse((s) => s.patch);
  // 감사 기록은 그 과정 강사만(보조강사에게는 탭을 숨긴다)
  const canViewAudit = useCourse((s) => s.canViewAudit);
  // 환경 변수는 강사만(값은 강사에게만 — 보조강사에게는 탭을 숨긴다). 실습 설정(content)은 보조강사에게 읽기만
  const canEditCourse = useCourse((s) => s.canEditCourse);
  const groups = (canViewAudit ? CS_GROUPS : CS_GROUPS.filter((g) => g.id !== 'audit'))
    .map((g) => (canEditCourse ? g : { ...g, tabs: g.tabs.filter((t) => t !== 'env') }));

  const curGroup = groups.find((g) => g.tabs.indexOf(csTab) >= 0) || groups[0];
  const inG = (id: CsTab) => curGroup.tabs.indexOf(id) >= 0;
  const setBodyCls = 'set-body' + (curGroup.id === 'general' ? ' is-2col' : '');
  const csGroups = groups.map((g) => {
    const cnt = g.id === 'people' ? assistN + studentN : null;
    return {
      id: g.id, label: g.label, hasCount: cnt != null, count: cnt,
      cls: g === curGroup ? 'set-subtab is-active' : 'set-subtab', on: g === curGroup,
      go: () => patch({ csTab: g.tabs[0] })
    };
  });

  return (
    <div className="set-wrap">
      <div className={setBodyCls}>
        <div className="set-subtabs" role="tablist" aria-label="과정 설정">
          {csGroups.map((t) => (
            <button key={t.id} type="button" role="tab" className={t.cls} aria-selected={t.on} onClick={t.go}>{t.label}{t.hasCount && <span className="set-count" style={{ marginLeft: 6 }}>{t.count}</span>}</button>
          ))}
        </div>

        {inG('basic') && <BasicSection />}
        {inG('entry') && <EntrySection />}
        {inG('features') && <FeaturesSection />}
        {inG('content') && <ContentSection />}
        {inG('env') && canEditCourse && <EnvSection />}
        {inG('keys') && <KeysSection />}
        {inG('ai') && <AiSection />}
        {inG('logs') && <LogsSection />}
        {inG('assist') && <AssistSection />}
        {inG('students') && <StudentsSection />}
        {inG('audit') && <AuditSection />}
      </div>
    </div>
  );
}
