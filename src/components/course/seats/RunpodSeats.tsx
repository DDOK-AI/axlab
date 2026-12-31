'use client';

// 강의실 화면 · RunPod 과정(docs/design-notes.md "RunPod 실습"): 위에 실습 시작/모두 시작/모두 종료 · 누적 추정 비용/예산 · 모두 시작 진행(수강생별),
// 아래 켜진 실습 환경 표(수강생 · 상태 · 실제로 쓴 GPU·클라우드 · 가동 시간 · 추정 비용 · 열기(새 탭, 감사 lab.staff_open)·정지).
// 소켓 runpod:update·runpod:start_all·runpod:alert 로 바로 바뀌고, 비용·가동 시간은 30초마다 다시 받는다. 강사만 시작·종료(보조강사는 보기·열기·정지).
// 그 아래 실습 볼륨(RunpodVolumes — 볼륨이 있으면 늘). 키를 쓸 수 없으면(없음·풀 수 없음) 맨 위에 띠.
// 수강생 PC 방식 과정에서도 남은 파드·볼륨이 있으면 RunpodLeftovers 띠(요약 · 모두 정지 · 실습 볼륨)가 강의실 화면 위에 보인다.
import { useEffect, useState } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { runpodImageInfo } from '@/lib/runpod';
import { POD_STATUS_LABEL, START_ALL_RESULT_LABEL, fmtUptime, fmtUsd, gpuShortName, rpHasLeftovers, rpKeyProblemText, type RpStaffPodDto } from '@/lib/course/runpod-view';
import RunpodVolumes from './RunpodVolumes';

const REFRESH_MS = 30_000;

function KeyBanner({ problem }: { problem: 'missing' | 'unreadable' | null | undefined }) {
  if (!problem) return null;
  return <div className="sc" role="alert" style={{ padding: '10px 16px', borderColor: '#F3C1B9', background: '#FDF2F0' }}><span className="serr" style={{ fontSize: 13 }}>{rpKeyProblemText(problem)}</span></div>;
}

/** 다시 받기(처음 + 30초마다) — 강의실 화면이 열려 있는 동안 */
function usePodsRefresh(): number {
  const load = useCourse((s) => s.rpLoadPods);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    void load();
    const t = setInterval(() => {
      setNow(Date.now());
      void load();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);
  return now;
}

/** 수강생 PC 방식 과정의 강의실 화면 위 — 남은 RunPod 파드·볼륨이 있을 때만(요약 · 모두 정지 · 실습 볼륨) */
export function RunpodLeftovers() {
  const d = useCourse((s) => s.rpPods.data);
  const canEdit = useCourse((s) => s.canEditCourse);
  const stopAll = useCourse((s) => s.rpStopAll);
  usePodsRefresh();
  if (!d || !rpHasLeftovers(d)) return null;
  const vols = (d.volumes?.length ?? 0) + (d.orphanVolumes?.length ?? 0);
  return (
    <>
      <section className="sc" aria-label="남은 RunPod 자원" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span className="pill pill-no">RunPod</span>
        <span style={{ fontSize: 13 }} role="status">수강생 PC 방식인데 RunPod 자원이 남아 비용이 나오고 있어요. 켜진 실습 환경 {d.pods.length}개 · 볼륨 {vols}개</span>
        {canEdit && d.pods.length > 0 && <button type="button" className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={stopAll}>모두 정지</button>}
      </section>
      <KeyBanner problem={d.keyProblem} />
      <RunpodVolumes />
    </>
  );
}

const statusPill = (p: RpStaffPodDto) => (p.status === 'running' ? 'pill pill-ok' : p.status === 'failed' ? 'pill pill-no' : p.status === 'creating' ? 'pill pill-blue' : 'pill');

function StartAllProgress() {
  const p = useCourse((s) => s.rpPods.data?.startAll ?? null);
  const [open, setOpen] = useState(false);
  if (!p) return null;
  const bad = p.results.filter((r) => r.result !== 'started' && r.result !== 'already_running');
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 100;
  return (
    <section className="sc" aria-label="모두 시작 진행" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 14, fontWeight: 600 }} role="status">{p.running ? '모두 시작하는 중 ' : '모두 시작 끝 '}{p.done}/{p.total}</strong>
        {bad.length > 0 && <span className="pill pill-no">{bad.length}명 열지 못함</span>}
        {p.results.length > 0 && <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)} style={{ marginLeft: 'auto' }}>{open ? '수강생별 결과 닫기' : '수강생별 결과'}</button>}
      </div>
      <span className="bar" aria-hidden="true"><span style={{ display: 'block', height: '100%', width: pct + '%', background: '#16181D', transition: 'width .2s' }}></span></span>
      {open && (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 2, fontSize: 13 }}>
          {p.results.map((r) => (
            <li key={r.userId}>
              <strong style={{ fontWeight: 600 }}>{r.userName || '이름 없음'}</strong> · <span className={r.result === 'started' || r.result === 'already_running' ? '' : 'serr'}>{START_ALL_RESULT_LABEL[r.result]}</span>
              {r.message && <span className="muted"> — {r.message}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function RunpodSeats() {
  const st = useCourse((s) => s.rpPods);
  const canEdit = useCourse((s) => s.canEditCourse);
  const load = useCourse((s) => s.rpLoadPods);
  const startLab = useCourse((s) => s.rpStartLab);
  const startAll = useCourse((s) => s.rpStartAll);
  const stopAll = useCourse((s) => s.rpStopAll);
  const stopPod = useCourse((s) => s.rpStopPod);
  const openPod = useCourse((s) => s.rpOpenPod);
  const now = usePodsRefresh();

  const d = st.data;
  if (!d) {
    return (
      <div className="empty">
        <strong style={{ fontSize: 15, fontWeight: 600 }}>{st.status === 'error' ? '실습 환경 목록을 불러오지 못했어요' : '불러오는 중이에요…'}</strong>
        {st.status === 'error' && <button type="button" className="btn btn-sm" onClick={() => void load()}>다시 시도</button>}
      </div>
    );
  }
  const pct = d.budgetUsd ? Math.min(100, Math.round((d.spentUsd / d.budgetUsd) * 100)) : 0;
  const starting = !!d.startAll?.running;

  return (
    <>
      <KeyBanner problem={d.keyProblem} />
      <section className="sc" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className={d.started ? 'pill pill-ok' : 'pill'}>{d.started ? '실습 시작됨' : d.selfStart ? '수강생이 직접 열 수 있음' : '실습 시작 전'}</span>
          <span className="muted" style={{ fontSize: 13 }}>켜진 실습 환경 {d.pods.length}개 · 최대 {d.maxPods}개</span>
          {canEdit && (
            <span style={{ display: 'flex', gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
              {!d.started && <button type="button" className="btn btn-sm" onClick={() => void startLab()} title="수강생이 각자 실습 환경을 열 수 있게 해요">실습 시작</button>}
              <button type="button" className="btn btn-sm btn-primary" onClick={startAll} disabled={starting}>모두 시작</button>
              <button type="button" className="btn btn-sm" onClick={stopAll} disabled={!d.started && d.pods.length === 0}>모두 종료</button>
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 13 }}>누적 추정 <strong className="mono">{fmtUsd(d.spentUsd)}</strong> / 예산 <span className="mono">{fmtUsd(d.budgetUsd)}</span></span>
          <span className="bar" style={{ width: 160 }} aria-hidden="true"><span style={{ display: 'block', height: '100%', width: pct + '%', background: pct >= 80 ? '#D97706' : '#16181D' }}></span></span>
          <span className="shint" style={{ margin: 0 }}>정확한 청구액은 RunPod 대시보드에서 확인하세요</span>
        </div>
      </section>
      <StartAllProgress />
      {d.pods.length === 0 ? (
        <div className="empty">
          <strong style={{ fontSize: 15, fontWeight: 600 }}>켜진 실습 환경이 없어요</strong>
          <span className="muted" style={{ fontSize: 13 }}>{d.started || d.selfStart ? '수강생이 학습 화면에서 "실습 열기"를 누르면 여기에 보여요.' : '"실습 시작"을 누르면 수강생이 각자 열 수 있고, "모두 시작"은 수강생 모두의 실습 환경을 지금 만들어요.'}</span>
        </div>
      ) : (
        <section className="sc" style={{ overflowX: 'auto' }}>
          <table className="ftable" style={{ minWidth: 720 }} aria-label="켜진 실습 환경">
            <thead><tr><th scope="col">수강생</th><th scope="col">상태</th><th scope="col">이미지</th><th scope="col">GPU · 클라우드</th><th scope="col">가동 시간</th><th scope="col">추정 비용</th><th scope="col"><span className="sr">작업</span></th></tr></thead>
            <tbody>
              {d.pods.map((p) => {
                const live = p.status === 'running';
                return (
                  <tr key={p.id}>
                    <td style={{ fontWeight: 500 }}>{p.userName || '이름 없음'}</td>
                    <td><span className={statusPill(p)}>{POD_STATUS_LABEL[p.status]}</span></td>
                    <td className="muted" style={{ fontSize: 13 }}>{runpodImageInfo(p.image)?.label ?? p.image}</td>
                    <td style={{ fontSize: 13 }}>{p.status === 'creating' ? <span className="muted">고르는 중</span> : <>{p.gpuType ? gpuShortName(p.gpuType) : 'CPU'}{p.cloudType && <span className="muted"> · {p.cloudType === 'SECURE' ? '보안' : '커뮤니티'}</span>}</>}</td>
                    <td className="mono" style={{ fontSize: 13 }}>{live ? fmtUptime(now - p.startedAt) : '—'}</td>
                    <td className="mono" style={{ fontSize: 13 }}>{fmtUsd(p.costUsd)}{p.costPerHr > 0 && <span className="muted"> · {fmtUsd(p.costPerHr)}/시간</span>}</td>
                    <td style={{ textAlign: 'right', padding: '4px 12px', whiteSpace: 'nowrap' }}>
                      <button type="button" className="btn btn-sm" onClick={() => void openPod(p.userId)} disabled={!live}>열기</button>{' '}
                      <button type="button" className="btn btn-sm" onClick={() => stopPod(p.userId)} disabled={p.status === 'stopping'}>정지</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
      <RunpodVolumes />
    </>
  );
}
