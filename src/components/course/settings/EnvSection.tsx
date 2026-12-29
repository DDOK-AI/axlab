'use client';

// 과정 설정 · 환경 변수 (학습자 실습 환경의 .env)
import { useCourse } from '@/lib/course/CourseStoreContext';
import { ENV_NAME_RE, ENV_RESERVED_NOTE, envSnapshot, isReservedEnv } from '@/lib/course/env';
import { PlusIcon, TrashIcon } from './icons';

export default function EnvSection() {
  const rows = useCourse((s) => s.envRows);
  const envSaved = useCourse((s) => s.envSaved);
  const envShow = useCourse((s) => s.envShow);
  const envSetRow = useCourse((s) => s.envSetRow);
  const envAdd = useCourse((s) => s.envAdd);
  const envRemove = useCourse((s) => s.envRemove);
  const envToggleShow = useCourse((s) => s.envToggleShow);
  const envRevert = useCourse((s) => s.envRevert);
  const envSave = useCourse((s) => s.envSave);

  // renderVals envV
  const errs: Record<string, string> = {};
  const seen: Record<string, boolean> = {};
  // 서버(src/server/course-env.ts)와 같은 규칙 — OPENAI_* 예약(OpenAI 호환 옵션)은 서버가 판단한다
  rows.forEach((r) => {
    const k = r.k.trim();
    if (!k && !r.v && !r.keep) return;
    // 예약 목록이 넓어지기 전에 저장된 이름 — 오류가 아니라 안내(그대로 두기로 저장된다)
    if (r.reserved) {
      seen[k] = true;
      return;
    }
    if (!k) errs[r.id] = '키 이름을 입력해 주세요';
    else if (!ENV_NAME_RE.test(k)) errs[r.id] = k.length > 64 ? '이름은 64자까지 쓸 수 있어요' : '영문 대문자, 숫자, _만 쓸 수 있어요';
    else if (isReservedEnv(k)) errs[r.id] = '시스템이 쓰는 이름이에요';
    else if (seen[k]) errs[r.id] = '이름이 겹쳐요';
    else if (r.lost && !r.v) errs[r.id] = '저장된 값을 읽을 수 없어요. 값을 다시 입력해 주세요';
    seen[k] = true;
  });
  const dirty = envSnapshot(rows) !== envSaved;
  const hasErr = Object.keys(errs).length > 0;
  const clean = !dirty;
  const cannotSave = !dirty || hasErr;

  return (
    <div className="sblk">
      <h3 className="ssec">환경 변수</h3>
      <section className="sc">
        <div className="kv-head" aria-hidden="true"><span>키 이름</span><span>값</span><span></span></div>
        {rows.map((r) => {
          const shown = !!envShow[r.id];
          const kCls = 'field mono' + (errs[r.id] ? ' is-bad' : '');
          const vLabel = (r.k || '새 키') + ' 값';
          const toggleLabel = shown ? '값 숨기기' : '값 보기';
          const removeLabel = (r.k || '빈 줄') + ' 삭제';
          return (
            <div key={r.id} className="kv-row">
              <input className={kCls} type="text" autoComplete="off" spellCheck={false} placeholder="KEY_NAME" aria-label="키 이름" value={r.k} readOnly={r.reserved} onChange={(e) => envSetRow(r.id, { k: e.target.value.toUpperCase().replace(/[\s-]+/g, '_') })} />
              <div style={{ display: 'flex', gap: 4, minWidth: 0 }}>
                <input className="field mono" type={shown ? 'text' : 'password'} autoComplete="off" spellCheck={false} placeholder={r.reserved ? '저장된 값 · 전달되지 않아요' : r.keep ? '저장된 값 · 보기를 누르면 보여요' : '값'} aria-label={vLabel} value={r.v} disabled={r.reserved} onChange={(e) => envSetRow(r.id, { v: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
                <button type="button" className="icon-btn" style={{ width: 36, height: 40 }} onClick={() => envToggleShow(r.id)} aria-label={toggleLabel} title={toggleLabel} disabled={r.reserved}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                </button>
              </div>
              <button type="button" className="icon-btn" style={{ width: 36, height: 40 }} onClick={() => envRemove(r.id)} aria-label={removeLabel} title="삭제">
                <TrashIcon />
              </button>
              {!!errs[r.id] && <span className="serr" style={{ gridColumn: '1 / -1', marginTop: -2 }}>{errs[r.id]}</span>}
              {r.reserved && <span className="shint" style={{ gridColumn: '1 / -1', margin: '-2px 0 0' }}>{ENV_RESERVED_NOTE}</span>}
            </div>
          );
        })}
        <div style={{ padding: '10px 16px' }}>
          <button type="button" className="btn btn-sm" onClick={envAdd}>
            <PlusIcon />
            추가
          </button>
        </div>
        <div className="sfoot">
          <span className="shint" style={{ marginRight: 'auto' }}>학습자 실습 폴더의 .env 로 전달돼요 · 학습자가 값을 볼 수 있어요</span>
          <button type="button" className="btn" onClick={envRevert} disabled={clean}>되돌리기</button>
          <button type="button" className="btn btn-primary" onClick={envSave} disabled={cannotSave}>저장</button>
        </div>
      </section>
    </div>
  );
}
