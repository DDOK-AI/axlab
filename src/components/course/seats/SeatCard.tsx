'use client';

// 자리 카드(원본에 없음 — docs/design-notes.md): 평가 카드(.qcard)·상태 표시(.pill) 그대로.
import { useCourse } from '@/lib/course/CourseStoreContext';
import { fmtLastSignal, fmtSeatEnv, fmtSeatMaterials, fmtSeatPractice, fmtSeatStats, seatIdeName, type SeatDto } from '@/lib/seats';

export default function SeatCard({ seat, now }: { seat: SeatDto; now: number }) {
  const openSeat = useCourse((s) => s.openSeat);
  const viewSeat = useCourse((s) => s.viewSeat);
  const revokeSeat = useCourse((s) => s.revokeSeat);
  const who = seat.userName || '이름 없음';
  const practice = fmtSeatPractice(seat.stats);
  const materials = fmtSeatMaterials(seat.stats);
  const envLine = fmtSeatEnv(seat.stats);
  return (
    <article className={seat.online ? 'qcard' : 'qcard is-locked'} aria-label={seat.name + ' · ' + who}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className={seat.online ? 'pill pill-ok' : 'pill'}>{seat.online ? '온라인' : '오프라인'}</span>
        <span className="muted mono" style={{ fontSize: 12 }}>{seatIdeName(seat.ide)}</span>
      </div>
      <h3 className="qcard-title">{seat.name}</h3>
      <div className="muted" style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 13 }}>
        <span style={{ color: '#16181D', fontWeight: 500 }}>{who}</span>
        <span>{[seat.hostname, seat.os].filter(Boolean).join(' · ') || '—'}</span>
        <span>{fmtSeatStats(seat.stats)}</span>
        {/* 실습 패키지(과정 가상 환경)·자료 — client 가 보고할 때만. 실패 한 줄은 오류 글자색(설정 화면 오류·자리 폐기 버튼과 같은 #A12D17) */}
        {practice && <span style={practice.failed ? { color: '#A12D17' } : undefined}>{practice.text}</span>}
        {materials && <span>{materials}</span>}
        {envLine && <span>{envLine}</span>}
        <span>마지막 신호 {fmtLastSignal(seat.lastSignalAt, now)}</span>
      </div>
      <div style={{ marginTop: 'auto', paddingTop: 12, display: 'flex', gap: 8 }}>
        <button type="button" className="btn" style={{ flex: 1 }} onClick={() => void viewSeat(seat.labId)} disabled={!seat.online} aria-label={who + ' 실습 보기'}>보기</button>
        <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={() => void openSeat(seat.labId)} disabled={!seat.online} aria-label={who + ' 실습 새 탭에서 열기'}>열기</button>
      </div>
      {/* 자리 폐기(원본에 없음): 오프라인 자리도 정리할 수 있게 늘 켜 둔다 — 확인 창(askThen) 뒤 */}
      <button type="button" className="btn btn-sm" style={{ marginTop: 8, alignSelf: 'flex-start', color: '#A12D17' }} onClick={() => revokeSeat(seat)} aria-label={who + ' 자리 폐기'}>자리 폐기</button>
    </article>
  );
}
