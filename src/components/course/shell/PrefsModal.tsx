'use client';

// 원본: Main.dc.html 환경 설정 모달 (2269–2315행) + renderVals pref/splitOptions
import { useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import type { CourseState } from '@/lib/course/store';
import { initialOf } from '@/lib/course/data';
import { api } from '@/lib/api';

type PrefKey = keyof CourseState['prefs'];

// 열 때마다 새로 그린다(표시 이름 입력값이 지난번 것으로 남지 않게)
export default function PrefsModal() {
  const prefsOpen = useCourse((s) => s.prefsOpen);
  return prefsOpen ? <PrefsDialog /> : null;
}

function PrefsDialog() {
  const store = useCourseStore();
  const prefs = useCourse((s) => s.prefs);
  const navOpen = useCourse((s) => s.navOpen);
  const split = useCourse((s) => s.split);
  const modalEscape = useCourse((s) => s.modalEscape);
  const patch = useCourse((s) => s.patch);
  const showToast = useCourse((s) => s.showToast);
  // 표시 이름(원본에 없음 — 강사·보조강사 본인 계정만, PATCH /api/me). '완료'를 누를 때 바뀌었으면 저장한다.
  const canEditName = useCourse((s) => s.canEditName);
  const myName = useCourse((s) => s.me.name);
  const [nameDraft, setNameDraft] = useState(myName);
  const [saving, setSaving] = useState(false);

  // 스토어로 올릴 후보: closePrefs, setPref
  const closePrefs = () => patch({ prefsOpen: false });
  const finish = async () => {
    const name = nameDraft.trim();
    if (!canEditName || name === myName) { closePrefs(); return; }
    if (!name || name.length > 40) { showToast('표시 이름은 1~40자로 입력해 주세요'); return; }
    if (saving) return;
    setSaving(true);
    const r = await api<{ name: string }>('PATCH', '/api/me', { name });
    setSaving(false);
    if (!r.ok || !r.data) {
      showToast(r.status === 400 ? '표시 이름은 1~40자로 입력해 주세요' : '표시 이름을 바꾸지 못했어요. 잠시 후 다시 시도해 주세요');
      return;
    }
    const me = store.getState().me;
    patch({ me: Object.assign({}, me, { name: r.data.name, init: initialOf(r.data.name) }), prefsOpen: false });
    showToast('표시 이름을 바꿨어요');
  };
  const setPref = (k: PrefKey) => (e: ChangeEvent<HTMLInputElement>) =>
    patch({ prefs: Object.assign({}, store.getState().prefs, { [k]: e.target.checked }) });
  const pref = {
    msg: { on: prefs.notifyMsg, set: setPref('notifyMsg') },
    quiz: { on: prefs.notifyQuiz, set: setPref('notifyQuiz') },
    sound: { on: prefs.sound, set: setPref('sound') },
    nav: { on: navOpen, set: (e: ChangeEvent<HTMLInputElement>) => patch({ navOpen: e.target.checked }) }
  };
  const splitVal = String(split);
  const splitOptions = [40, 50, 60].indexOf(split) >= 0
    ? [{ v: '40', t: '교안 40 : 실습 60' }, { v: '50', t: '교안 50 : 실습 50' }, { v: '60', t: '교안 60 : 실습 40' }]
    : [{ v: String(split), t: '직접 조절 (' + split + ' : ' + (100 - split) + ')' }, { v: '40', t: '교안 40 : 실습 60' }, { v: '50', t: '교안 50 : 실습 50' }, { v: '60', t: '교안 60 : 실습 40' }];
  const onSplit = (e: ChangeEvent<HTMLSelectElement>) => patch({ split: Number(e.target.value) });
  const modalKey = (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pf-title" onKeyDown={modalKey} style={{ maxWidth: 460 }}>
        <div className="modal-head">
          <h2 id="pf-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>환경 설정</h2>
          <button type="button" className="icon-btn" onClick={closePrefs} aria-label="닫기">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
          </button>
        </div>
        <div className="modal-body">
          {canEditName && (
            <div className="form-sec">
              <p className="sec-title">내 정보</p>
              <div className="fld">
                <label htmlFor="pf-name" className="field-label">표시 이름</label>
                <input id="pf-name" className="field" type="text" autoComplete="name" maxLength={40} value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} />
              </div>
            </div>
          )}
          <div className="form-sec">
            <p className="sec-title">알림</p>
            <label className="switch-row">
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><strong style={{ fontSize: 14, fontWeight: 500 }}>새 메시지 알림</strong><span className="muted" style={{ fontSize: 12 }}>DM과 내 글에 달린 댓글을 알려 줘요</span></span>
              <input type="checkbox" role="switch" className="switch" checked={pref.msg.on} onChange={pref.msg.set} />
            </label>
            <label className="switch-row">
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><strong style={{ fontSize: 14, fontWeight: 500 }}>퀴즈 마감 알림</strong><span className="muted" style={{ fontSize: 12 }}>마감 24시간 전에 알려 줘요</span></span>
              <input type="checkbox" role="switch" className="switch" checked={pref.quiz.on} onChange={pref.quiz.set} />
            </label>
            <label className="switch-row">
              <span style={{ fontSize: 14, fontWeight: 500 }}>알림 소리</span>
              <input type="checkbox" role="switch" className="switch" checked={pref.sound.on} onChange={pref.sound.set} />
            </label>
          </div>
          <div className="form-sec">
            <p className="sec-title">학습 화면</p>
            <label className="switch-row">
              <span style={{ fontSize: 14, fontWeight: 500 }}>사이드바 펼쳐 두기</span>
              <input type="checkbox" role="switch" className="switch" checked={pref.nav.on} onChange={pref.nav.set} />
            </label>
            <div className="fld">
              <label htmlFor="pf-split" className="field-label">같이보기 화면 비율</label>
              <select id="pf-split" className="field" value={splitVal} onChange={onSplit}>
                {splitOptions.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
              </select>
            </div>
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn btn-primary" onClick={finish} disabled={saving}>완료</button>
        </div>
      </div>
    </div>
  );
}
