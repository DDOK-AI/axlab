'use client';

// 강의실 화면의 책상 하나(원본에 없음 — docs/design-notes.md "강의실"): 모니터(누르면 실습 보기) + 이름 + 부하 한 줄.
// 문제(끊김·패키지 실패·설치 중)는 늘 보이고, PC 정보와 자리 폐기는 '자세히' 안에 둔다.
import { useCourse } from '@/lib/course/CourseStoreContext';
import { fmtLastSignal, fmtSeatEnv, fmtSeatLoad, fmtSeatMaterials, fmtSeatPractice, fmtSeatStats, seatIdeName, type SeatDto } from '@/lib/seats';

export default function SeatCard({ seat, now }: { seat: SeatDto; now: number }) {
  const openSeat = useCourse((s) => s.openSeat);
  const viewSeat = useCourse((s) => s.viewSeat);
  const revokeSeat = useCourse((s) => s.revokeSeat);
  const who = seat.userName || '이름 없음';
  const practice = fmtSeatPractice(seat.stats);
  const materials = fmtSeatMaterials(seat.stats);
  const envLine = fmtSeatEnv(seat.stats);
  // 실패 한 줄은 오류 글자색(설정 화면 오류·자리 폐기 버튼과 같은 #A12D17)
  const practiceLine = practice && <span style={practice.failed ? { color: '#A12D17' } : undefined}>{practice.text}</span>;
  const practiceNow = !!practice && (practice.failed || seat.stats?.practice?.state === 'installing');
  return (
    <article className={seat.online ? 'desk' : 'desk is-off'} aria-label={seat.name + ' · ' + who}>
      <button type="button" className="desk-screen" onClick={() => void viewSeat(seat.labId)} disabled={!seat.online} aria-label={who + ' 실습 보기'}>
        <span className="mono">{seatIdeName(seat.ide)}</span>
        <strong>{seat.online ? '실습 보기' : '연결 끊김'}</strong>
      </button>
      <h3 className="desk-who">{who}</h3>
      <div className="desk-lines">
        <span>{seat.name}</span>
        <span>{seat.online ? fmtSeatLoad(seat.stats) : '마지막 신호 ' + fmtLastSignal(seat.lastSignalAt, now)}</span>
        {practiceNow && practiceLine}
      </div>
      <details className="desk-more">
        <summary>자세히</summary>
        <div className="desk-lines">
          <span>{[seat.hostname, seat.os].filter(Boolean).join(' · ') || '—'}</span>
          <span>{fmtSeatStats(seat.stats)}</span>
          {!practiceNow && practiceLine}
          {materials && <span>{materials}</span>}
          {envLine && <span>{envLine}</span>}
          <span>마지막 신호 {fmtLastSignal(seat.lastSignalAt, now)}</span>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void openSeat(seat.labId)} disabled={!seat.online} aria-label={who + ' 실습 새 탭에서 열기'}>새 탭에서 열기</button>
        {/* 자리 폐기(원본에 없음): 오프라인 자리도 정리할 수 있게 늘 켜 둔다 — 확인 창(askThen) 뒤 */}
        <button type="button" className="btn btn-sm" style={{ color: '#A12D17' }} onClick={() => revokeSeat(seat)} aria-label={who + ' 자리 폐기'}>자리 폐기</button>
      </details>
    </article>
  );
}
