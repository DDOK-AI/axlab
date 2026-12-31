'use client';

// 과정 설정 · 실습 환경 · 작업 보존(S3 · 네트워크 볼륨 · 보존 없음) — 세 카드 중 하나와 그 방식의 칸.
import { useEffect } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { RUNPOD_LIMITS, type RunpodPersistence as Persistence } from '@/lib/runpod';
import type { RpDraft, RpField, RpSettingsDto } from '@/lib/course/runpod-view';

const CARDS: { v: Persistence; title: string; text: string }[] = [
  { v: 's3', title: 'S3 저장소', text: '실습 환경을 끌 때 작업 폴더를 S3 호환 저장소(AWS S3·R2·MinIO 등)에 올리고, 다시 열면 되살려요. 실습 자료 전달에도 써요' },
  { v: 'volume', title: '네트워크 볼륨', text: '수강생마다 RunPod 네트워크 볼륨을 하나 만들어 작업 폴더로 붙여요. 정한 데이터센터에서만 실습 환경이 열려요' },
  { v: 'none', title: '보존 없음', text: '실습 환경을 끄면(유휴 자동 정지 포함) 작업이 사라져요. 한 번 쓰고 버리는 실습에 맞아요' },
];

function S3Fields({ draft, saved, readOnly, err }: { draft: RpDraft; saved: RpSettingsDto; readOnly: boolean; err?: string }) {
  const setDraft = useCourse((s) => s.rpSetDraft);
  const test = useCourse((s) => s.rpS3Test);
  const runTest = useCourse((s) => s.rpTestS3);
  const s3 = draft.s3;
  const set = (k: keyof RpDraft['s3']) => (e: { target: { value: string } }) => setDraft({ s3: { ...s3, [k]: e.target.value } });
  const field = (k: keyof RpDraft['s3'], label: string, placeholder: string, type = 'text') => (
    <label className="fld" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span className="field-label">{label}</span>
      <input className="field mono" type={type} autoComplete="off" spellCheck={false} placeholder={placeholder} value={s3[k]} readOnly={readOnly} onChange={set(k)} />
    </label>
  );
  const secretHint = saved.s3?.unreadable ? '저장된 비밀 키를 읽을 수 없어요. 다시 적어 주세요'
    : saved.s3?.hasSecret ? '저장됨 ••••' + saved.s3.secretLast4 + ' · 바꿀 때만 입력하세요' : '';
  return (
    <div className="srow" style={{ alignItems: 'flex-start' }}>
      <span className="k">S3 저장소</span>
      <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 8 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, alignContent: 'start', alignItems: 'start' }}>
          {field('endpoint', '주소', 'https://s3.ap-northeast-2.amazonaws.com')}
          {field('bucket', '버킷', 'my-bucket')}
          {field('region', '리전', 'us-east-1')}
          {field('prefix', '경로 접두사', 'axlp')}
          {field('accessKeyId', '접근 키', 'AKIA…')}
          {!readOnly && field('secretAccessKey', '비밀 키', saved.s3?.hasSecret ? '저장됨 · 바꿀 때만 입력' : '비밀 키', 'password')}
        </div>
        {secretHint && <span className="shint" style={{ margin: 0 }}>{secretHint}</span>}
        <span className="shint" style={{ margin: 0 }}>수강생마다 접두사/과정/수강생/workspace.tar.gz에 저장돼요. 파드에는 서명된 주소만 가고 접근 키는 가지 않아요</span>
        {err && <span className="serr">{err}</span>}
        {!readOnly && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={() => void runTest()} disabled={!!err || test.status === 'testing'}>{test.status === 'testing' ? '확인하는 중…' : '연결 시험'}</button>
            <span className="shint" style={{ margin: 0 }}>입력한 값으로 연결을 확인해요. 저장하지 않아도 돼요</span>
            {test.status === 'ok' && <span className="sok">{test.message}</span>}
            {test.status === 'fail' && <span className="serr" role="alert">{test.message}</span>}
          </span>
        )}
      </div>
    </div>
  );
}

function VolumeFields({ draft, readOnly, problems }: { draft: RpDraft; readOnly: boolean; problems: Partial<Record<RpField, string>> }) {
  const setDraft = useCourse((s) => s.rpSetDraft);
  const options = useCourse((s) => s.rpOptions);
  const loadOptions = useCourse((s) => s.rpLoadOptions);
  const deleteVolumes = useCourse((s) => s.rpDeleteVolumes);
  useEffect(() => { void loadOptions('dc'); }, [loadOptions]);
  const v = draft.volume;
  const dcs = options.datacenters ?? [];
  const known = dcs.some((d) => d.id === v.dataCenterId);
  return (
    <div className="srow" style={{ alignItems: 'flex-start' }}>
      <span className="k">네트워크 볼륨</span>
      <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap', gap: 8 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, alignContent: 'start', alignItems: 'start' }}>
          <label className="fld" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="field-label">데이터센터</span>
            <select className="field" value={v.dataCenterId} disabled={readOnly || !options.datacenters} onChange={(e) => setDraft({ volume: { ...v, dataCenterId: e.target.value } })}>
              <option value="">{options.datacenters ? '데이터센터 고르기…' : 'RunPod 목록을 불러오는 중…'}</option>
              {v.dataCenterId && !known && <option value={v.dataCenterId}>{v.dataCenterId}</option>}
              {dcs.map((d) => <option key={d.id} value={d.id}>{d.id} · {d.location || d.name}</option>)}
            </select>
          </label>
          <label className="fld" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="field-label">볼륨 크기 (GB · {RUNPOD_LIMITS.volumeSizeGb[0]}~{RUNPOD_LIMITS.volumeSizeGb[1]})</span>
            <input className={'field mono' + (problems.volumeSize ? ' is-bad' : '')} inputMode="numeric" value={v.sizeGb} readOnly={readOnly} onChange={(e) => setDraft({ volume: { ...v, sizeGb: e.target.value } })} />
          </label>
        </div>
        {options.dcErr && <span className="serr">{options.dcErr}</span>}
        {problems.volume && <span className="serr">{problems.volume}</span>}
        {problems.volumeSize && <span className="serr">{problems.volumeSize}</span>}
        <span className="shint" style={{ margin: 0 }}>볼륨은 수강생이 처음 열 때 만들고, 강사가 지우기 전까지 남아 저장 비용이 계속 나와요. 그 데이터센터에 자리가 없으면 실습 환경이 열리지 않아요(커뮤니티 클라우드는 쓰지 않아요)</span>
        {!readOnly && <span><button type="button" className="btn btn-sm" onClick={deleteVolumes}>수강생 볼륨 모두 지우기</button></span>}
      </div>
    </div>
  );
}

export default function RunpodPersistence({ draft, saved, readOnly, problems }: { draft: RpDraft; saved: RpSettingsDto; readOnly: boolean; problems: Partial<Record<RpField, string>> }) {
  const setDraft = useCourse((s) => s.rpSetDraft);
  return (
    <>
      <h3 className="ssec" style={{ marginTop: 8 }}>작업 보존</h3>
      <section className="sc">
        <div className="srow" style={{ alignItems: 'flex-start' }}>
          <span className="k">보존 방식</span>
          <div className="v" role="radiogroup" aria-label="작업 보존 방식" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, alignItems: 'stretch' }}>
            {CARDS.map((c) => (
              <label key={c.v} className={'perm' + (draft.persistence === c.v ? ' is-on' : '')}>
                <input type="radio" name="rp-persistence" checked={draft.persistence === c.v} disabled={readOnly} onChange={() => setDraft({ persistence: c.v })} />
                <span><strong style={{ fontSize: 14, fontWeight: 600 }}>{c.title}</strong><span className="muted" style={{ display: 'block', fontSize: 12 }}>{c.text}</span></span>
              </label>
            ))}
          </div>
        </div>
        {draft.persistence === 's3' && <S3Fields draft={draft} saved={saved} readOnly={readOnly} err={problems.s3} />}
        {draft.persistence === 'volume' && <VolumeFields draft={draft} readOnly={readOnly} problems={problems} />}
        {draft.persistence === 'none' && (
          <div className="srow"><span className="k">주의</span><span className="v"><span className="serr" style={{ fontSize: 13 }}>수강생 작업이 남지 않아요. 실습 환경이 꺼지면(유휴 {draft.idleMinutes}분 · 모두 종료 · 최대 수명) 만든 파일이 모두 사라져요</span></span></div>
        )}
      </section>
    </>
  );
}
