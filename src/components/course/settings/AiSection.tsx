'use client';

// 과정 설정 · AI 튜터 (API 키, 모델, 한도)
import { useCourse } from '@/lib/course/CourseStoreContext';
import SecretKeyField from './SecretKeyField';

export default function AiSection() {
  const ai = useCourse((s) => s.ai);
  const featureOff = useCourse((s) => !s.features.tutor);
  const setAi = useCourse((s) => s.setAi);
  const aiRunTest = useCourse((s) => s.aiRunTest);
  const aiSaveKey = useCourse((s) => s.aiSaveKey);
  const aiStartEdit = useCourse((s) => s.aiStartEdit);
  const aiCancelEdit = useCourse((s) => s.aiCancelEdit);
  const aiRemoveKey = useCourse((s) => s.aiRemoveKey);
  const aiSaveSettings = useCourse((s) => s.aiSaveSettings);

  // renderVals aiV
  const monthly = Number(ai.monthly);
  const pct = monthly ? Math.min(100, Math.round(ai.used / monthly * 100)) : 0;
  const settingsSame = (['model', 'monthly', 'perUser', 'alert'] as const).every((k) => ai[k] === ai.savedSettings[k]);
  const usageText = ai.used.toLocaleString() + (monthly ? ' / ' + monthly.toLocaleString() : '회');

  return (
    <div className="sblk">
      <h3 className="ssec">설정</h3>
      {featureOff && <p className="shint" style={{ margin: 0 }}>AI 튜터가 꺼져 있어요.</p>}
      <section className="sc">
        <div className="srow">
          <span className="k">API 키</span>
          <SecretKeyField
            k={ai} inputId="ai-key" label="API 키"
            onDraft={(v) => setAi({ draft: v, test: null })}
            runTest={aiRunTest}
            saveKey={aiSaveKey}
            startEdit={aiStartEdit}
            cancelEdit={aiCancelEdit}
            remove={aiRemoveKey}
          />
        </div>
        <div className="srow">
          <label htmlFor="ai-model" className="k">모델</label>
          <div className="v">
            <select id="ai-model" className="field" value={ai.model} onChange={(e) => setAi({ model: e.target.value })}>
              <option value="fast">빠른 응답</option>
              <option value="balanced">균형</option>
              <option value="best">고성능</option>
            </select>
          </div>
        </div>
        <div className="srow">
          <label htmlFor="ai-monthly" className="k">월 한도</label>
          <div className="v">
            <select id="ai-monthly" className="field" value={ai.monthly} onChange={(e) => setAi({ monthly: e.target.value })}>
              <option value="1000">1,000회</option>
              <option value="3000">3,000회</option>
              <option value="5000">5,000회</option>
              <option value="0">제한 없음</option>
            </select>
          </div>
        </div>
        <div className="srow">
          <label htmlFor="ai-peruser" className="k">1인 일일 한도</label>
          <div className="v">
            <select id="ai-peruser" className="field" value={ai.perUser} onChange={(e) => setAi({ perUser: e.target.value })}>
              <option value="10">10회</option>
              <option value="30">30회</option>
              <option value="50">50회</option>
              <option value="0">제한 없음</option>
            </select>
          </div>
        </div>
        <label className="srow" style={{ cursor: 'pointer' }}>
          <span className="k">80% 도달 알림</span>
          <span className="v"><input type="checkbox" role="switch" className="switch" checked={ai.alert} onChange={(e) => setAi({ alert: e.target.checked })} aria-label="80% 도달 알림" /></span>
        </label>
        <div className="srow">
          <span className="k">이번 달</span>
          <div className="v">
            <div className="bar" style={{ flex: 1, minWidth: 120, height: 6 }} aria-hidden="true"><div style={{ height: '100%', width: (monthly ? pct : 0) + '%', background: pct >= 80 ? '#D97706' : '#16181D' }}></div></div>
            <span className="mono" style={{ fontSize: 13 }}>{usageText}</span>
          </div>
        </div>
        <div className="sfoot">
          <button type="button" className="btn btn-primary" onClick={aiSaveSettings} disabled={settingsSame}>저장</button>
        </div>
      </section>
    </div>
  );
}
