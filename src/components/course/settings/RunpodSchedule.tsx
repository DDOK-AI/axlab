'use client';

// 과정 설정 · 실습 환경 · 예약 실습 시간(KST) — 한 번(시작·끝 날짜와 시각) · 매주(요일·시작·끝 시각). 시작 시각에 "실습 시작",
// 미리 열기를 켜면 10분 전에 수강생 모두의 실습 환경을 만들고, 끝 시각에 모두 종료. 검사는 서버(겹침·12시간·20개) — 안내를 그대로 보인다.
import { useCourse } from '@/lib/course/CourseStoreContext';
import { RUNPOD_SCHEDULE_LIMITS } from '@/lib/runpod';
import { WEEK_DAYS, newOnceRow, newWeeklyRow, type RpScheduleRow } from '@/lib/course/runpod-view';
import { PlusIcon, TrashIcon } from './icons';

export default function RunpodSchedule({ readOnly }: { readOnly: boolean }) {
  const sc = useCourse((s) => s.rpSchedule);
  const setRows = useCourse((s) => s.rpSetSchedule);
  const save = useCourse((s) => s.rpSaveSchedule);
  const rows = sc.rows;
  const upd = (id: string, p: Partial<RpScheduleRow>) => setRows(rows.map((r) => (r.id === id ? ({ ...r, ...p } as RpScheduleRow) : r)));
  const full = rows.length >= RUNPOD_SCHEDULE_LIMITS.entries;

  return (
    <>
      <h3 className="ssec" style={{ marginTop: 8 }}>예약 실습 시간</h3>
      <section className="sc">
        <div className="srow"><span className="shint" style={{ margin: 0, gridColumn: '1 / -1' }}>시각은 모두 한국 시간이에요. 시작 시각에 실습을 시작하고 끝 시각에 모두 종료해요. 미리 열기를 켜면 시작 {RUNPOD_SCHEDULE_LIMITS.prewarmLeadMinutes}분 전에 수강생 모두의 실습 환경을 만들어 둬요(그만큼 비용이 나와요).</span></div>
        {rows.length === 0 && <div className="srow"><span className="muted" style={{ fontSize: 13, gridColumn: '1 / -1' }}>예약이 없어요</span></div>}
        {rows.map((r, i) => (
          <div key={r.id} className="srow" style={{ alignItems: 'flex-start' }}>
            <span className="k">{r.kind === 'once' ? '한 번' : '매주'}</span>
            <div className="v" style={{ gap: 8 }}>
              {r.kind === 'once' ? (
                <>
                  <input type="datetime-local" className="field mono" aria-label={'예약 ' + (i + 1) + ' 시작'} value={r.startAt} readOnly={readOnly} onChange={(e) => upd(r.id, { startAt: e.target.value })} style={{ width: 'auto' }} />
                  <span className="muted">~</span>
                  <input type="datetime-local" className="field mono" aria-label={'예약 ' + (i + 1) + ' 끝'} value={r.endAt} readOnly={readOnly} onChange={(e) => upd(r.id, { endAt: e.target.value })} style={{ width: 'auto' }} />
                </>
              ) : (
                <>
                  <span role="group" aria-label={'예약 ' + (i + 1) + ' 요일'} style={{ display: 'flex', gap: 4 }}>
                    {WEEK_DAYS.map((d) => {
                      const on = r.days.includes(d.n);
                      return (
                        <button key={d.n} type="button" className={'btn btn-sm' + (on ? ' btn-primary' : '')} aria-pressed={on} disabled={readOnly} style={{ minWidth: 32, padding: '0 6px' }}
                          onClick={() => upd(r.id, { days: on ? r.days.filter((x) => x !== d.n) : r.days.concat([d.n]) })}>{d.label}</button>
                      );
                    })}
                  </span>
                  <input type="time" className="field mono" aria-label={'예약 ' + (i + 1) + ' 시작 시각'} value={r.start} readOnly={readOnly} onChange={(e) => upd(r.id, { start: e.target.value })} style={{ width: 'auto' }} />
                  <span className="muted">~</span>
                  <input type="time" className="field mono" aria-label={'예약 ' + (i + 1) + ' 끝 시각'} value={r.end} readOnly={readOnly} onChange={(e) => upd(r.id, { end: e.target.value })} style={{ width: 'auto' }} />
                </>
              )}
              <label className="check" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={r.prewarm} disabled={readOnly} aria-label={'예약 ' + (i + 1) + ' 미리 열기'} onChange={(e) => upd(r.id, { prewarm: e.target.checked })} />
                <span>미리 열기</span>
              </label>
              {!readOnly && <button type="button" className="icon-btn" style={{ width: 36, height: 40 }} aria-label={'예약 ' + (i + 1) + ' 삭제'} title="삭제" onClick={() => setRows(rows.filter((x) => x.id !== r.id))}><TrashIcon /></button>}
            </div>
          </div>
        ))}
        {!readOnly && (
          <div className="sfoot">
            <button type="button" className="btn btn-sm" disabled={full} onClick={() => setRows(rows.concat([newOnceRow()]))}><PlusIcon /> 한 번</button>
            <button type="button" className="btn btn-sm" disabled={full} onClick={() => setRows(rows.concat([newWeeklyRow()]))} style={{ marginRight: 'auto' }}><PlusIcon /> 매주</button>
            {sc.err && <span className="serr" role="alert">{sc.err}</span>}
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={!sc.dirty || sc.saving}>{sc.saving ? '저장하는 중…' : '예약 저장'}</button>
          </div>
        )}
      </section>
    </>
  );
}
