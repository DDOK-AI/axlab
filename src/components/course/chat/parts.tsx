'use client';

// 메시지·댓글이 같이 쓰는 조각: 머리줄, 반응 목록, 반응 선택창, 아이콘
import { EMOJIS } from '@/lib/course/data';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import type { MsgVM } from './selectors';

export function SmileIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M8.5 14.5a4 4 0 0 0 7 0"></path><path d="M9 9.5h.01M15 9.5h.01"></path></svg>
  );
}

export function SendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"></path></svg>
  );
}

// 원본 togglePicker — 누른 시점의 pickerFor로 판단
export function useTogglePicker(): (key: string) => void {
  const store = useCourseStore();
  return (key) => { const st = store.getState(); st.patch({ pickerFor: st.pickerFor === key ? null : key }); };
}

export function MsgHead({ m }: { m: MsgVM }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <strong style={{ fontSize: 14, fontWeight: 600 }}>{m.name}</strong>
      {m.hasRole && <span className="pill" style={{ height: 20, fontSize: 11 }}>{m.role}</span>}
      <span style={{ fontSize: 12 }} className="muted">{m.time}</span>
    </div>
  );
}

// 반응 버튼 목록 (withAdd: 본문 메시지에만 붙는 반응 추가 버튼)
export function Reacts({ m, withAdd }: { m: MsgVM; withAdd?: boolean }) {
  const toggleReact = useCourse((s) => s.toggleReact);
  const togglePicker = useTogglePicker();
  return (
    <div className="reacts">
      {m.reacts.map((r) => (
        <button key={r.emoji} type="button" className={r.cls} onClick={() => toggleReact(m.ch, m.id, m.parentId, r.emoji)} aria-label={r.label} aria-pressed={r.mine}><span className="react-emoji" aria-hidden="true">{r.emoji}</span><span aria-hidden="true">{r.count}</span></button>
      ))}
      {withAdd && (
        <button type="button" className="react react-add" onClick={() => togglePicker(m.key)} aria-label="반응 추가">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M8.5 14.5a4 4 0 0 0 7 0"></path><path d="M9 9.5h.01M15 9.5h.01"></path></svg>
        </button>
      )}
    </div>
  );
}

// 메시지 위에 뜨는 반응 선택창
export function Picker({ m }: { m: MsgVM }) {
  const toggleReact = useCourse((s) => s.toggleReact);
  return (
    <div className="picker" role="group" aria-label="반응 선택">
      {EMOJIS.map((e) => <button key={e} type="button" className="pick" onClick={() => toggleReact(m.ch, m.id, m.parentId, e)} aria-label={e + ' 반응 남기기'}>{e}</button>)}
    </div>
  );
}
