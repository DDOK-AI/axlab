'use client';

// 원본: design/source/Main.dc.html 2017–2098 — 채널 만들기 · 새 다이렉트 메시지 모달
import type { KeyboardEvent } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { isComposing } from '@/lib/course/data';
import { dmPeopleOf } from './selectors';
import { selectPeople } from '@/lib/course/store';

function CloseIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
  );
}

function NewChannelModal() {
  const channels = useCourse((s) => s.channels);
  const newChName = useCourse((s) => s.newChName);
  const newChDesc = useCourse((s) => s.newChDesc);
  const newChPost = useCourse((s) => s.newChPost);
  const patch = useCourse((s) => s.patch);
  const modalEscape = useCourse((s) => s.modalEscape);
  const createChannel = useCourse((s) => s.createChannel);

  const chSlug = newChName.trim().replace(/\s+/g, '-');
  const cannotCreateCh = !chSlug || channels.some((c) => c.name === chSlug);
  const chDup = !!chSlug && channels.some((c) => c.name === chSlug);
  const permAll = { on: newChPost === 'all', cls: newChPost === 'all' ? 'perm is-on' : 'perm' };
  const permStaff = { on: newChPost === 'staff', cls: newChPost === 'staff' ? 'perm is-on' : 'perm' };
  const closeChModal = () => patch({ chModal: null });
  const modalKey = (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };
  const onNewChKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); createChannel(); }
  };

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="nc-title" onKeyDown={modalKey} style={{ maxWidth: 420 }}>
        <div className="modal-head">
          <h2 id="nc-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>채널 만들기</h2>
          <button type="button" className="icon-btn" onClick={closeChModal} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="nc-name" style={{ fontSize: 13, fontWeight: 500 }} className="muted">채널 이름</label>
            <div style={{ position: 'relative' }}>
              <span aria-hidden="true" className="muted" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', fontSize: 14 }}>#</span>
              <input id="nc-name" className="field" type="text" autoComplete="off" maxLength={30} placeholder="예: 4주차-실습" value={newChName} onChange={(e) => patch({ newChName: e.target.value })} onKeyDown={onNewChKey} style={{ paddingLeft: 28 }} />
            </div>
            <span style={{ fontSize: 12 }} className="muted">띄어쓰기는 하이픈(-)으로 바뀌어요.</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="nc-desc" className="field-label">설명 <span style={{ fontWeight: 400 }}>(선택)</span></label>
            <input id="nc-desc" className="field" type="text" autoComplete="off" maxLength={60} placeholder="이 채널은 어떤 이야기를 나누나요?" value={newChDesc} onChange={(e) => patch({ newChDesc: e.target.value })} />
          </div>
          <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <legend className="field-label" style={{ padding: 0, marginBottom: 6 }}>글쓰기 권한</legend>
            <label className={permAll.cls}>
              <input type="radio" name="nc-perm" value="all" checked={permAll.on} onChange={() => patch({ newChPost: 'all' })} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <strong style={{ fontSize: 14, fontWeight: 600 }}>모든 멤버</strong>
                <span className="muted" style={{ fontSize: 12 }}>강사, 보조강사, 수강생 모두 글을 쓸 수 있어요.</span>
              </span>
            </label>
            <label className={permStaff.cls}>
              <input type="radio" name="nc-perm" value="staff" checked={permStaff.on} onChange={() => patch({ newChPost: 'staff' })} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <strong style={{ fontSize: 14, fontWeight: 600 }}>강사·보조강사만</strong>
                <span className="muted" style={{ fontSize: 12 }}>수강생은 읽기, 반응, 댓글만 할 수 있어요. 공지용 채널에 알맞아요.</span>
              </span>
            </label>
          </fieldset>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={closeChModal}>취소</button>
          {chDup && <span role="alert" style={{ fontSize: 13, color: '#A12D17', marginRight: 'auto', alignSelf: 'center' }}>이미 있는 채널 이름이에요</span>}
          <button type="button" className="btn btn-primary" onClick={() => createChannel()} disabled={cannotCreateCh}>만들기</button>
        </div>
      </div>
    </div>
  );
}

function NewDmModal() {
  const people = useCourse(selectPeople);
  const dms = useCourse((s) => s.dms);
  const dmQuery = useCourse((s) => s.dmQuery);
  const patch = useCourse((s) => s.patch);
  const modalEscape = useCourse((s) => s.modalEscape);
  const openDm = useCourse((s) => s.openDm);

  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');
  // 수강생은 강사·보조강사에게만 DM 을 연다(서버 규칙과 같다)
  const dmPeople = dmPeopleOf(people, dms, dmQuery).filter((p) => isStaff || p.sub !== '수강생');
  const noDmPeople = dmPeople.length === 0;
  const closeChModal = () => patch({ chModal: null });
  const modalKey = (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="nd-title" onKeyDown={modalKey} style={{ maxWidth: 420 }}>
        <div className="modal-head">
          <h2 id="nd-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>새 다이렉트 메시지</h2>
          <button type="button" className="icon-btn" onClick={closeChModal} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body" style={{ paddingBottom: 20 }}>
          <label htmlFor="nd-search" className="sr">이름 검색</label>
          <input id="nd-search" className="field" type="search" autoComplete="off" placeholder="이름으로 찾기" value={dmQuery} onChange={(e) => patch({ dmQuery: e.target.value })} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {dmPeople.map((p) => (
              <button key={p.who} type="button" className="person" onClick={() => openDm(p.who, p.sub)}>
                <div className={p.avCls} aria-hidden="true">{p.init}</div>
                <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.35 }}>
                  <strong style={{ fontSize: 14, fontWeight: 600 }}>{p.name}</strong>
                  <span style={{ fontSize: 12 }} className="muted">{p.sub}</span>
                </span>
              </button>
            ))}
            {noDmPeople && (
              <p style={{ margin: 0, padding: '20px 8px', textAlign: 'center', fontSize: 14 }} className="muted">일치하는 사람이 없어요.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ChatModals() {
  const chModal = useCourse((s) => s.chModal);
  return (
    <>
      {chModal === 'channel' && <NewChannelModal />}
      {chModal === 'dm' && <NewDmModal />}
    </>
  );
}
