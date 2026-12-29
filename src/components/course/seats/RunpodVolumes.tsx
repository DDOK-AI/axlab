'use client';

// 자리 대시보드 · 실습 볼륨(최종 리뷰 I1): 교육생 네트워크 볼륨이 하나라도 있으면 보존 방식·실습 방식과 상관없이 보인다 — 볼륨은 강사가 지우기 전까지
// 남아 저장 비용이 나온다. 교육생마다 한 줄(과정에서 빠진 교육생 표시 · 켜진 실습 환경이 있으면 지울 수 없음) + 맞추기가 찾은 기록에 없는 볼륨.
// 강사만 지우기(한 명·모두 — 켜진 실습 환경이 있는 교육생은 건너뜀), 보조강사는 보기만. 목록은 GET …/runpod/pods 에 함께 온다.
import { useCourse } from '@/lib/course/CourseStoreContext';
import { kstStamp } from '@/lib/time';

export default function RunpodVolumes() {
  const d = useCourse((s) => s.rpPods.data);
  const canEdit = useCourse((s) => s.canEditCourse);
  const deleteOne = useCourse((s) => s.rpDeleteVolume);
  const deleteAll = useCourse((s) => s.rpDeleteVolumes);
  const deleteOrphan = useCourse((s) => s.rpDeleteOrphanVolume);
  const vols = d?.volumes ?? [];
  const orphans = d?.orphanVolumes ?? [];
  if (!vols.length && !orphans.length) return null;
  const removed = vols.filter((v) => !v.member).length;
  const totalGb = vols.reduce((s, v) => s + v.sizeGb, 0) + orphans.reduce((s, v) => s + v.sizeGb, 0);
  return (
    <section className="sc" aria-label="실습 볼륨" style={{ overflowX: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '12px 16px' }}>
        <strong style={{ fontSize: 14, fontWeight: 600 }}>실습 볼륨</strong>
        <span className="muted" style={{ fontSize: 13 }}>{vols.length + orphans.length}개 · {totalGb}GB</span>
        {removed > 0 && <span className="pill pill-no">과정에서 빠진 교육생 {removed}명</span>}
        {orphans.length > 0 && <span className="pill pill-no">기록에 없는 볼륨 {orphans.length}개</span>}
        {canEdit && vols.length > 0 && <button type="button" className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={deleteAll}>교육생 볼륨 모두 지우기</button>}
      </div>
      <span className="shint" style={{ margin: '0 16px 8px', display: 'block' }}>볼륨은 지우기 전까지 남아 RunPod 저장 비용이 계속 나와요. 켜진 실습 환경이 있는 교육생의 볼륨은 지울 수 없어요</span>
      <table className="ftable" style={{ minWidth: 640 }} aria-label="교육생 네트워크 볼륨">
        <thead><tr><th scope="col">교육생</th><th scope="col">상태</th><th scope="col">데이터센터</th><th scope="col">크기</th><th scope="col">만든 때</th><th scope="col"><span className="sr">작업</span></th></tr></thead>
        <tbody>
          {vols.map((v) => (
            <tr key={'u:' + v.userId}>
              <td style={{ fontWeight: 500 }}>{v.userName || '이름 없음'}</td>
              <td>{!v.member ? <span className="pill pill-no">과정에서 빠진 교육생</span> : v.inUse ? <span className="pill pill-ok">사용 중</span> : <span className="pill">보관 중</span>}</td>
              <td className="mono" style={{ fontSize: 13 }}>{v.dataCenterId}</td>
              <td className="mono" style={{ fontSize: 13 }}>{v.sizeGb}GB</td>
              <td className="muted" style={{ fontSize: 13 }}>{kstStamp(v.createdAt)}</td>
              <td style={{ textAlign: 'right', padding: '4px 12px', whiteSpace: 'nowrap' }}>
                {canEdit && <button type="button" className="btn btn-sm" onClick={() => deleteOne(v.userId)} disabled={v.inUse} title={v.inUse ? '켜진 실습 환경을 먼저 꺼 주세요' : undefined} aria-label={(v.userName || '교육생') + ' 볼륨 지우기'}>지우기</button>}
              </td>
            </tr>
          ))}
          {orphans.map((o) => (
            <tr key={'o:' + o.volumeId}>
              <td style={{ fontWeight: 500 }}>{o.userName || '알 수 없음'}</td>
              <td><span className="pill pill-no">기록에 없는 볼륨</span></td>
              <td className="mono" style={{ fontSize: 13 }}>{o.dataCenterId}</td>
              <td className="mono" style={{ fontSize: 13 }}>{o.sizeGb}GB</td>
              <td className="muted" style={{ fontSize: 13 }}>{kstStamp(o.firstSeenAt)} 발견</td>
              <td style={{ textAlign: 'right', padding: '4px 12px', whiteSpace: 'nowrap' }}>
                {canEdit && <button type="button" className="btn btn-sm" onClick={() => deleteOrphan(o.volumeId)} aria-label={'기록에 없는 볼륨 ' + o.name + ' 지우기'}>지우기</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
