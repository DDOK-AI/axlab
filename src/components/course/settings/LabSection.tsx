'use client';

// 과정 설정 · 실습 환경(원본에 없음 — docs/design-notes.md "RunPod 실습"): 실습 방식(교육생 PC / RunPod)과 RunPod 실습 설정.
// 강사만 저장, 보조강사는 읽기만. 저장 전 칸별 안내는 화면이, 최종 검사는 서버가 한다(서버가 준 안내는 저장 버튼 옆에 그대로).
import { useEffect } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { RUNPOD_LIMITS, runpodImageInfo } from '@/lib/runpod';
import {
  RP_ENV_EXPOSED, RP_IMAGE_OPTIONS, deliveryItemText, deliveryText, gpuShortName, isGpuImage, rpCommunityOff, rpDraftDirty, rpDraftProblems,
  rpMoveGpu, rpWithImage, type RpDraft,
} from '@/lib/course/runpod-view';
import { kstStamp } from '@/lib/time';
import RunpodPersistence from './RunpodPersistence';
import RunpodSchedule from './RunpodSchedule';

const num = (label: string, id: string, value: string, unit: string, lim: readonly [number, number], set: (v: string) => void, readOnly: boolean, err?: string) => (
  <div className="srow">
    <label htmlFor={id} className="k">{label}</label>
    <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 4 }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input id={id} className={'field mono' + (err ? ' is-bad' : '')} inputMode="numeric" style={{ width: 120 }} value={value} readOnly={readOnly} onChange={(e) => set(e.target.value)} />
        <span className="muted" style={{ fontSize: 13 }}>{unit} · {lim[0]}~{lim[1]}</span>
      </span>
      {err && <span className="serr">{err}</span>}
    </div>
  </div>
);

const gpuBtnId = (id: string, dir: 'up' | 'down') => 'rp-gpu-' + dir + '-' + id.replace(/[^A-Za-z0-9]/g, '_');

function GpuList({ draft, readOnly, err }: { draft: RpDraft; readOnly: boolean; err?: string }) {
  const options = useCourse((s) => s.rpOptions);
  const loadOptions = useCourse((s) => s.rpLoadOptions);
  const setDraft = useCourse((s) => s.rpSetDraft);
  useEffect(() => { void loadOptions('gpu'); }, [loadOptions]);
  const byId = new Map((options.gpuTypes ?? []).map((g) => [g.id, g]));
  const left = (options.gpuTypes ?? []).filter((g) => !draft.gpuTypes.includes(g.id));
  const full = draft.gpuTypes.length >= RUNPOD_LIMITS.gpuTypes;
  const communityOff = rpCommunityOff(draft);
  const price = (id: string) => {
    const g = byId.get(id);
    return g ? g.memoryInGb + 'GB · 보안 $' + g.securePrice.toFixed(2) + '/시간' + (g.communityPrice ? ' · 커뮤니티 $' + g.communityPrice.toFixed(2) : '') : '';
  };
  // 옮긴 GPU 의 같은 방향 버튼에 초점을 둔다 — 끝에 닿아 그 버튼이 꺼지면 반대 방향 버튼으로(초점을 잃지 않게)
  const move = (i: number, delta: number) => {
    const id = draft.gpuTypes[i];
    const next = rpMoveGpu(draft.gpuTypes, i, delta);
    setDraft({ gpuTypes: next });
    const j = next.indexOf(id);
    const atEnd = delta < 0 ? j === 0 : j === next.length - 1;
    requestAnimationFrame(() => document.getElementById(gpuBtnId(id, (delta < 0) !== atEnd ? 'up' : 'down'))?.focus());
  };
  return (
    <div className="srow" style={{ alignItems: 'flex-start' }}>
      <span className="k">GPU 종류</span>
      <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 6 }}>
        <span className="shint" style={{ margin: 0 }}>위에서부터 재고를 시도해요. 자리가 없으면 다음 GPU 로 넘어가요.</span>
        {draft.gpuTypes.length === 0 && <span className="muted" style={{ fontSize: 13 }}>아직 고른 GPU 가 없어요</span>}
        {draft.gpuTypes.length > 0 && (
          <ol aria-label="GPU 우선순위" style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {draft.gpuTypes.map((id, i) => (
              <li key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', border: '1px solid #E6E8EC', borderRadius: 8 }}>
                <span className="mono muted" style={{ width: 18, fontSize: 12 }}>{i + 1}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 14, fontWeight: 500 }}>{gpuShortName(id)}</span>
                  <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>{price(id)}</span>
                </span>
                {!readOnly && (
                  <>
                    <button id={gpuBtnId(id, 'up')} type="button" className="btn btn-sm" aria-label={gpuShortName(id) + ' 위로'} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                    <button id={gpuBtnId(id, 'down')} type="button" className="btn btn-sm" aria-label={gpuShortName(id) + ' 아래로'} disabled={i === draft.gpuTypes.length - 1} onClick={() => move(i, 1)}>↓</button>
                    <button type="button" className="btn btn-sm" aria-label={gpuShortName(id) + ' 빼기'} onClick={() => setDraft({ gpuTypes: draft.gpuTypes.filter((x) => x !== id) })}>빼기</button>
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
        {!readOnly && (
          <select className="field" aria-label="GPU 추가" value="" disabled={full || !options.gpuTypes} onChange={(e) => { if (e.target.value) setDraft({ gpuTypes: draft.gpuTypes.concat([e.target.value]) }); }}>
            <option value="">{full ? 'GPU 는 ' + RUNPOD_LIMITS.gpuTypes + '개까지 고를 수 있어요' : options.gpuTypes ? 'GPU 추가…' : 'RunPod 목록을 불러오는 중…'}</option>
            {left.map((g) => <option key={g.id} value={g.id}>{gpuShortName(g.id)} · {g.memoryInGb}GB · 보안 ${g.securePrice.toFixed(2)}/시간{g.secureCloud ? '' : ' (보안 재고 없음)'}</option>)}
          </select>
        )}
        {options.gpuErr && <span className="serr">{options.gpuErr}</span>}
        {err && <span className="serr">{err}</span>}
        <label className="check" style={{ marginTop: 4, color: communityOff ? '#5A606C' : undefined }}>
          <input type="checkbox" checked={draft.communityFallback && !communityOff} disabled={readOnly || !!communityOff} onChange={(e) => setDraft({ communityFallback: e.target.checked })} />
          <span>커뮤니티 클라우드도 시도<small>{communityOff || '보안 클라우드에 자리가 모두 없으면 같은 순서로 커뮤니티 클라우드에서 한 번 더 찾아요 (더 싸지만 개인 호스트예요)'}</small></span>
        </label>
      </div>
    </div>
  );
}

export default function LabSection() {
  const rp = useCourse((s) => s.rp);
  const canEdit = useCourse((s) => s.canEditCourse);
  const delivery = useCourse((s) => s.rpDelivery);
  const py = useCourse((s) => s.rpPyproject);
  const runpodKey = useCourse((s) => s.keys.runpod.hasKey);
  const load = useCourse((s) => s.rpLoadSettings);
  const keysLoad = useCourse((s) => s.keysLoad);
  const setDraft = useCourse((s) => s.rpSetDraft);
  const save = useCourse((s) => s.rpSave);
  const revert = useCourse((s) => s.rpRevert);
  const setBackend = useCourse((s) => s.rpSetBackend);
  const uploadPy = useCourse((s) => s.rpUploadPyproject);
  const clearPy = useCourse((s) => s.rpClearPyproject);
  const patch = useCourse((s) => s.patch);
  useEffect(() => {
    void load();
    if (canEdit) void keysLoad();
  }, [load, keysLoad, canEdit]);

  if (rp.status !== 'ready' || !rp.saved || !rp.draft) {
    return (
      <div className="sblk">
        <h3 className="ssec">실습 환경</h3>
        <section className="sc"><div className="srow"><span className="shint" style={{ margin: 0 }} role="status">{rp.status === 'error' ? '실습 환경 설정을 불러오지 못했어요. 탭을 다시 열어 주세요' : '불러오는 중이에요…'}</span></div></section>
      </div>
    );
  }
  const saved = rp.saved;
  const d = rp.draft;
  const ro = !canEdit;
  const info = runpodImageInfo(d.image);
  const gpu = isGpuImage(d.image);
  const probs = rpDraftProblems(d, saved);
  const dirty = rpDraftDirty(d, saved);
  const hasProblem = Object.keys(probs).length > 0;
  const runpodOn = saved.labBackend === 'runpod';
  // 저장 전에도 지금 고르는 보존 방식 기준으로 안내한다
  const dl = delivery ? deliveryText(delivery, d.persistence) : null;
  const diskLim = gpu ? RUNPOD_LIMITS.diskGbGpu : RUNPOD_LIMITS.diskGbCpu;

  return (
    <div className="sblk">
      <h3 className="ssec">실습 환경</h3>
      <section className="sc">
        <div className="srow" style={{ alignItems: 'flex-start' }}>
          <span className="k">실습 방식</span>
          <div className="v" role="radiogroup" aria-label="실습 방식" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, alignContent: 'start' }}>
              <label className={'perm' + (!runpodOn ? ' is-on' : '')}>
                <input type="radio" name="lab-backend" checked={!runpodOn} disabled={ro} onChange={() => void setBackend('client')} />
                <span><strong style={{ fontSize: 14, fontWeight: 600 }}>교육생 PC</strong><span className="muted" style={{ display: 'block', fontSize: 12 }}>교육생이 자기 PC 에서 axlp client 를 실행해 자리에 앉아요</span></span>
              </label>
              <label className={'perm' + (runpodOn ? ' is-on' : '')}>
                <input type="radio" name="lab-backend" checked={runpodOn} disabled={ro} onChange={() => void setBackend('runpod')} />
                <span><strong style={{ fontSize: 14, fontWeight: 600 }}>RunPod</strong><span className="muted" style={{ display: 'block', fontSize: 12 }}>교육생마다 클라우드 실습 환경(Jupyter·VS Code, GPU 가능)을 열어 줘요</span></span>
              </label>
            </div>
            {!runpodOn && canEdit && (!runpodKey || !saved.saved) && (
              <span className="shint" style={{ margin: 0 }}>
                RunPod 으로 바꾸려면 먼저 {!runpodKey ? <button type="button" className="link-btn" style={{ fontSize: 13 }} onClick={() => patch({ csTab: 'keys' })}>관리 키 탭에서 RunPod 키</button> : null}{!runpodKey && !saved.saved ? '와 ' : ''}{!saved.saved ? '아래 RunPod 실습 설정' : ''}{!saved.saved ? '을' : '를'} 저장해 주세요
              </span>
            )}
            {runpodOn && <span className="shint" style={{ margin: 0 }}>교육생 PC 로 바꿀 때 켜진 실습 환경이 있으면 함께 끌지 물어요. 남은 실습 환경·볼륨은 강의실 탭에서 계속 보고 끌 수 있어요</span>}
          </div>
        </div>
      </section>

      <h3 className="ssec" style={{ marginTop: 8 }}>RunPod 실습 설정</h3>
      <section className="sc">
        <div className="srow" style={{ alignItems: 'flex-start' }}>
          <label htmlFor="rp-image" className="k">실습 이미지</label>
          <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 4 }}>
            <select id="rp-image" className="field" value={d.image} disabled={ro} onChange={(e) => setDraft(rpWithImage(d, e.target.value))}>
              {RP_IMAGE_OPTIONS.map((o) => <option key={o.image} value={o.image}>{o.label}</option>)}
            </select>
            {info && <span className="shint" style={{ margin: 0 }}>{info.desc} · 이미지 {info.imageGb}GB</span>}
            {!gpu && <span className="shint" style={{ margin: 0 }}>CPU 파드는 보안 클라우드만 써요</span>}
          </div>
        </div>
        {gpu && <GpuList draft={d} readOnly={ro} err={probs.gpuTypes} />}
        {num('디스크', 'rp-disk', d.diskGb, 'GB', diskLim, (v) => setDraft({ diskGb: v }), ro, probs.diskGb)}
      </section>

      <RunpodPersistence draft={d} saved={saved} readOnly={ro} problems={probs} />

      <h3 className="ssec" style={{ marginTop: 8 }}>비용 안전장치</h3>
      <section className="sc">
        {num('유휴 자동 정지', 'rp-idle', d.idleMinutes, '분 동안 쓰지 않으면 꺼요', RUNPOD_LIMITS.idleMinutes, (v) => setDraft({ idleMinutes: v }), ro, probs.idleMinutes)}
        {num('과정 예산', 'rp-budget', d.budgetUsd, '달러 · 넘으면 새 실습 환경을 막아요', RUNPOD_LIMITS.budgetUsd, (v) => setDraft({ budgetUsd: v }), ro, probs.budgetUsd)}
        {num('최대 동시 파드 수', 'rp-maxpods', d.maxPods, '개', RUNPOD_LIMITS.maxPods, (v) => setDraft({ maxPods: v }), ro, probs.maxPods)}
        {num('파드 최대 수명', 'rp-maxhours', d.maxHours, '시간 지나면 꺼요', RUNPOD_LIMITS.maxHours, (v) => setDraft({ maxHours: v }), ro, probs.maxHours)}
        <label className="srow" style={{ cursor: ro ? 'default' : 'pointer' }}>
          <span className="k">교육생이 직접 열기</span>
          <span className="v" style={{ gap: 8 }}>
            <input type="checkbox" role="switch" className="switch" checked={d.selfStart} disabled={ro} onChange={(e) => setDraft({ selfStart: e.target.checked })} aria-label="교육생이 직접 열기" />
            <span className="muted" style={{ fontSize: 13 }}>{d.selfStart ? '강사가 실습을 시작하지 않아도 교육생이 언제든 열 수 있어요' : '강사가 강의실 탭에서 "실습 시작"을 눌러야 교육생이 열 수 있어요'}</span>
          </span>
        </label>
        <div className="srow"><span className="k">추정 비용</span><span className="v"><span className="shint" style={{ margin: 0 }}>비용은 파드 시간당 가격 × 켜진 시간으로 추정해요. 실제 청구액은 RunPod 대시보드가 정본이에요</span></span></div>
        <div className="sfoot">
          {rp.err ? <span className="serr" role="alert" style={{ marginRight: 'auto' }}>{rp.err}</span> : <span className="shint" style={{ marginRight: 'auto' }}>{RP_ENV_EXPOSED}</span>}
          {canEdit && <button type="button" className="btn" onClick={revert} disabled={!dirty}>되돌리기</button>}
          {canEdit && <button id="rp-save" type="button" className="btn btn-primary" onClick={() => void save()} disabled={(!dirty && saved.saved) || hasProblem || rp.saving}>{rp.saving ? '저장하는 중…' : '저장'}</button>}
          {!canEdit && <span className="shint">실습 환경은 과정 강사가 바꿀 수 있어요</span>}
        </div>
      </section>

      <h3 className="ssec" style={{ marginTop: 8 }}>실습 자료·패키지 전달</h3>
      <section className="sc">
        {dl && (
          <div className="srow" style={{ alignItems: 'flex-start' }}>
            <span className="k">전달 방식</span>
            <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 4 }}>
              <span className={dl.tone === 'ok' ? 'sok' : 'serr'} style={{ fontSize: 13 }}>{dl.text}</span>
              {delivery && delivery.mode !== 'none' && (delivery.mode === 's3') === (d.persistence === 's3') && <span className="shint" style={{ margin: 0 }}>실습 자료 {deliveryItemText(delivery.shared)} · pyproject {deliveryItemText(delivery.pyproject)}</span>}
              {dirty && <span className="shint" style={{ margin: 0 }}>저장하지 않은 설정 기준이에요 — 저장하면 그대로 적용돼요</span>}
            </div>
          </div>
        )}
        <input id="rp-py" type="file" multiple accept=".toml,.lock" className="sr" onChange={(e) => { void uploadPy(e.target.files); e.target.value = ''; }} />
        <div className="srow" style={{ alignItems: 'flex-start' }}>
          <span className="k">pyproject.toml</span>
          <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 6 }}>
            <span style={{ fontSize: 13 }}>
              {!py || py.source === 'none' ? '보낼 pyproject 가 없어요 — 이미지에 든 패키지만 써요'
                : py.source === 'preset' ? '실습 패키지 묶음으로 만든 pyproject 를 보내요'
                  : '올린 pyproject.toml' + (py.hasUvLock ? ' + uv.lock' : '') + ' · ' + Math.max(1, Math.round(py.size / 1024)) + 'KB' + (py.updatedAt ? ' · ' + kstStamp(py.updatedAt) : '')}
            </span>
            <span className="shint" style={{ margin: 0 }}>파드가 켜질 때 uv 로 설치해요. pyproject.toml 을 올리면 패키지 묶음보다 먼저 써요(uv.lock 은 함께 고르면 같이 올라가요, 각 256KB까지)</span>
            {canEdit && (
              <span style={{ display: 'flex', gap: 6 }}>
                <label htmlFor="rp-py" className="btn btn-sm" style={{ cursor: 'pointer' }}>{py?.source === 'uploaded' ? '교체' : 'pyproject.toml 올리기'}</label>
                {py?.source === 'uploaded' && <button type="button" className="btn btn-sm" onClick={clearPy}>지우기</button>}
              </span>
            )}
          </div>
        </div>
      </section>

      <RunpodSchedule readOnly={ro} />
    </div>
  );
}
