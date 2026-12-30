'use client';

// 강의실(원본에 없음 — docs/design-notes.md): 이 과정에 앉은 교육생 PC 를 교탁 앞 책상으로 보여 준다(강사·보조강사).
// 책상은 두 개씩 붙이고(.desk-pair) 자리 이름 순서로 고정한다 — 연결이 바뀌어도 위치가 움직이지 않는다, '보기' 는 과정 설정 모달(.scrim/.modal) 틀에 실습 iframe.
import { useEffect, useRef, useState } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { LAB_SANDBOX, classroomRows, classroomSummary } from '@/lib/seats';
import { CloseIcon } from '../settings/icons';
import SeatCard from './SeatCard';
import RunpodSeats, { RunpodLeftovers } from './RunpodSeats';

function SeatViewModal() {
  const seatView = useCourse((s) => s.seatView);
  const seats = useCourse((s) => s.seats);
  const closeSeatView = useCourse((s) => s.closeSeatView);
  const openSeat = useCourse((s) => s.openSeat);
  const viewSeat = useCourse((s) => s.viewSeat);
  useEffect(() => () => closeSeatView(), [closeSeatView]);
  // 열리면 닫기 버튼에 초점(Esc 는 과정 화면 공통 onEscape 가 닫는다)
  const closeRef = useRef<HTMLButtonElement>(null);
  const openFor = seatView?.labId;
  useEffect(() => {
    if (openFor) closeRef.current?.focus();
  }, [openFor]);
  if (!seatView) return null;
  const seat = seats.find((x) => x.labId === seatView.labId);
  const title = seat ? seat.name + ' · ' + (seat.userName || '이름 없음') : '실습 보기';
  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="seat-view-title" style={{ maxWidth: 1200, height: 'calc(100vh - 32px)' }}>
        <div className="modal-head">
          <h2 id="seat-view-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{title}</h2>
          <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button type="button" className="btn btn-sm" onClick={() => void openSeat(seatView.labId)} disabled={!seatView.url}>새 탭에서 열기</button>
            <button ref={closeRef} type="button" className="icon-btn" onClick={closeSeatView} aria-label="닫기"><CloseIcon /></button>
          </span>
        </div>
        {seatView.url ? (
          <iframe key={seatView.url} src={seatView.url} title={title + ' 실습 화면'} sandbox={LAB_SANDBOX} allow="clipboard-read; clipboard-write" style={{ flex: 1, width: '100%', border: 0, borderTop: '1px solid #E6E8EC' }} />
        ) : (
          // 자리가 끊김 — 다시 붙으면 새 티켓으로 저절로 다시 연다
          <div className="iframe-box" role="status">
            <strong style={{ fontSize: 14, fontWeight: 600, color: '#3A404C' }}>자리 PC 가 연결되지 않았어요</strong>
            <span style={{ fontSize: 13 }}>다시 연결되면 저절로 열려요.</span>
            <button type="button" className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => void viewSeat(seatView.labId)}>다시 열기</button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function SeatsView() {
  const seats = useCourse((s) => s.seats);
  const labBackend = useCourse((s) => s.labBackend);
  // '마지막 신호' 표시를 30초마다 다시 그린다(오늘/어제 경계)
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  if (labBackend === 'runpod') {
    return (
      <div style={{ padding: '32px 20px 56px', display: 'flex', justifyContent: 'center' }}>
        <div style={{ width: '100%', maxWidth: 1200, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
            <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>강의실</h2>
            <span style={{ fontSize: 13 }} className="muted">RunPod 실습 환경</span>
          </div>
          <RunpodSeats />
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: '32px 20px 56px', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 1200, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>강의실</h2>
          <span style={{ fontSize: 13 }} className="muted">{classroomSummary(seats)}</span>
        </div>
        {/* 교육생 PC 로 바꾼 뒤에도 남은 RunPod 파드·볼륨(있을 때만) — 보고 끄고 지울 수 있게 */}
        <RunpodLeftovers />
        {seats.length === 0 && (
          <div className="empty">
            <strong style={{ fontSize: 15, fontWeight: 600 }}>아직 강의실에 앉은 교육생이 없어요</strong>
            <span className="muted" style={{ fontSize: 13 }}>
              {labBackend === 'url' ? '이 서버는 실습 주소(LAB_IFRAME_URL)로 실습 환경을 띄우고 있어요.' : '교육생이 자기 PC 에서 axlp client 를 실행하고 자리에 앉으면 여기에 보여요.'}
            </span>
          </div>
        )}
        {seats.length > 0 && (
          <div className="room">
            <div className="room-front" aria-hidden="true">교탁</div>
            <div className="room-desks">
              {classroomRows(seats).map((pair) => (
                <div key={pair[0].labId} className="desk-pair">
                  {pair.map((s) => <SeatCard key={s.labId} seat={s} now={now} />)}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <SeatViewModal />
    </div>
  );
}
