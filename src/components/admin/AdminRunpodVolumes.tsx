'use client';

// 서버 관리 화면(/admin/audit 위) · 기록에 없는 RunPod 네트워크 볼륨(정리기 맞추기가 찾음 — src/server/runpod/volumes.ts).
// 과정을 모르는 것까지 모두. 남아 있는 동안 저장 비용이 나온다 — 저절로 지우지 않으므로 여기서 확인하고 지운다. 없으면 아무것도 그리지 않는다.
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { RpOrphanVolumeDto } from '@/lib/course/runpod-view';
import { kstStamp } from '@/lib/time';

export default function AdminRunpodVolumes() {
  const [vols, setVols] = useState<RpOrphanVolumeDto[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const fetchVols = useCallback(async (): Promise<RpOrphanVolumeDto[] | null> => {
    const r = await api<{ volumes?: RpOrphanVolumeDto[] }>('GET', '/api/admin/runpod/volumes');
    return r.ok && r.data?.volumes ? r.data.volumes : null;
  }, []);
  const load = async () => {
    const v = await fetchVols();
    if (v) setVols(v);
  };
  useEffect(() => {
    void fetchVols().then((v) => {
      if (v) setVols(v);
    });
  }, [fetchVols]);
  if (!vols.length) return null;
  const remove = async (v: RpOrphanVolumeDto) => {
    if (!window.confirm('기록에 없는 볼륨 ' + v.name + ' 을 지울까요? 안의 데이터가 사라지고 되돌릴 수 없어요.')) return;
    setBusy(v.volumeId);
    const r = await api<{ error?: string }>('DELETE', '/api/admin/runpod/volumes', { volumeId: v.volumeId });
    setBusy('');
    const err = r.data?.error ?? '';
    setMsg(r.ok ? '볼륨을 지웠어요' : /[가-힣]/.test(err) ? err : '볼륨을 지우지 못했어요. 잠시 후 다시 시도해 주세요');
    await load();
  };
  return (
    <>
      <h3 className="ssec">기록에 없는 RunPod 볼륨</h3>
      <p className="shint" style={{ margin: '0 0 8px' }}>RunPod 에 남아 저장 비용이 나오지만 AXLAB 기록에 없는 이 서버의 네트워크 볼륨이에요. 저절로 지우지 않아요 — 필요 없으면 지워 주세요.</p>
      <section className="sc" aria-label="기록에 없는 RunPod 볼륨" style={{ overflowX: 'auto', marginBottom: 16 }}>
        <table className="ftable" style={{ minWidth: 640 }}>
          <thead><tr><th scope="col">이름</th><th scope="col">과정 · 교육생(짐작)</th><th scope="col">데이터센터</th><th scope="col">크기</th><th scope="col">발견</th><th scope="col"><span className="sr">작업</span></th></tr></thead>
          <tbody>
            {vols.map((v) => (
              <tr key={v.volumeId}>
                <td className="mono" style={{ fontSize: 13 }}>{v.name}</td>
                <td style={{ fontSize: 13 }}>{v.courseName ? v.courseName + (v.userName ? ' · ' + v.userName : '') : <span className="muted">과정을 몰라요</span>}</td>
                <td className="mono" style={{ fontSize: 13 }}>{v.dataCenterId}</td>
                <td className="mono" style={{ fontSize: 13 }}>{v.sizeGb}GB</td>
                <td className="muted" style={{ fontSize: 13 }}>{kstStamp(v.firstSeenAt)}</td>
                <td style={{ textAlign: 'right', padding: '4px 12px' }}><button type="button" className="btn btn-sm" disabled={busy === v.volumeId} onClick={() => void remove(v)}>지우기</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {msg && <p className="shint" role="status" style={{ margin: '0 0 8px' }}>{msg}</p>}
    </>
  );
}
