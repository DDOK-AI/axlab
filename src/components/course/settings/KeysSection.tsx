'use client';

// 과정 설정 · 관리 키 (RunPod·OpenRouter 관리 키 + 학습자별 OpenRouter 키 발급·회수 + OpenAI 호환 이름 옵션)
import { useEffect } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import type { KeyId } from '@/lib/course/types';
import SecretKeyField from './SecretKeyField';

function KeyRow({ id, label }: { id: KeyId; label: string }) {
  const k = useCourse((s) => s.keys[id]);
  const setKey = useCourse((s) => s.setKey);
  const keyRunTest = useCourse((s) => s.keyRunTest);
  const keySaveKey = useCourse((s) => s.keySaveKey);
  const keyStartEdit = useCourse((s) => s.keyStartEdit);
  const keyCancelEdit = useCourse((s) => s.keyCancelEdit);
  const keyRemove = useCourse((s) => s.keyRemove);
  return (
    <div className="srow">
      <span className="k">{label}</span>
      <SecretKeyField
        k={k} inputId={'key-' + id} label={label}
        onDraft={(v) => setKey(id, { draft: v, test: null })}
        runTest={() => keyRunTest(id)}
        saveKey={() => keySaveKey(id)}
        startEdit={() => keyStartEdit(id)}
        cancelEdit={() => keyCancelEdit(id)}
        remove={() => keyRemove(id)}
      />
    </div>
  );
}

// renderVals orV
function LearnerKeys() {
  const orLimit = useCourse((s) => s.orLimit);
  const master = useCourse((s) => s.keys.openrouter.hasKey);
  const learners = useCourse((s) => s.orLearners);
  const patch = useCourse((s) => s.patch);
  const orIssue = useCourse((s) => s.orIssue);
  const orIssueAll = useCourse((s) => s.orIssueAll);
  const orRevoke = useCourse((s) => s.orRevoke);

  const pending = learners.filter((x) => x.state === 'none' || x.state === 'revoked');
  const noMaster = !master;
  const cannotIssueAll = !master || pending.length === 0;
  const issueAllLabel = pending.length ? pending.length + '명 발급' : '모두 발급됨';

  return (
    <section className="sc">
      <div className="shead">
        <strong style={{ fontSize: 14, fontWeight: 600 }}>학습자별 OpenRouter 키</strong>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <select className="field" aria-label="1인 한도" style={{ width: 'auto', minHeight: 32, fontSize: 13 }} value={orLimit} onChange={(e) => patch({ orLimit: e.target.value })}>
            <option value="1">1인 $1</option>
            <option value="3">1인 $3</option>
            <option value="5">1인 $5</option>
            <option value="10">1인 $10</option>
          </select>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => orIssueAll()} disabled={cannotIssueAll}>{issueAllLabel}</button>
        </span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="ftable" style={{ minWidth: 600 }}>
          <thead><tr><th scope="col">학습자</th><th scope="col">키</th><th scope="col">사용</th><th scope="col">상태</th><th scope="col"><span className="sr">작업</span></th></tr></thead>
          <tbody>
            {learners.map((x) => {
              const active = x.state === 'active' || x.state === 'exhausted';
              const pct = active && x.limitUsd > 0 ? Math.min(100, Math.round(x.usageUsd / x.limitUsd * 100)) : 0;
              const key = x.last4 ? 'sk-or-••••' + x.last4 : '—';
              const usage = active ? '$' + x.usageUsd.toFixed(2) + ' / $' + x.limitUsd.toFixed(2) : '—';
              const pendingRevoke = x.state === 'revoke_pending';
              const status = pendingRevoke ? '회수 대기' : x.state === 'exhausted' ? '한도 도달' : x.state === 'active' ? '사용 중' : x.state === 'revoked' ? '회수됨' : '미발급';
              const pillCls = pendingRevoke || x.state === 'exhausted' ? 'pill pill-no' : x.state === 'active' ? 'pill pill-ok' : 'pill';
              return (
                <tr key={x.userId}>
                  {/* 명단에서 빠진 사람: 자동 회수가 안 됐거나(회수 대기) 아직 살아 있는 키만 남는다 — 다시 회수할 수 있게 */}
                  <td style={{ fontWeight: 500 }}>{x.name}{x.removed && <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}> · 명단에서 빠짐</span>}</td>
                  <td className="mono muted" style={{ fontSize: 13 }}>{key}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="mono" style={{ fontSize: 13 }}>{usage}</span>
                      {active && <div className="bar" style={{ width: 64 }} aria-hidden="true"><div style={{ height: '100%', width: pct + '%', background: pct >= 80 ? '#D97706' : '#16181D' }}></div></div>}
                    </div>
                  </td>
                  <td><span className={pillCls}>{status}</span></td>
                  <td style={{ textAlign: 'right', padding: '4px 12px', whiteSpace: 'nowrap' }}>
                    {!active && !pendingRevoke && !x.removed && <button type="button" className="btn btn-sm" onClick={() => orIssue([x.userId])} disabled={noMaster}>{x.state === 'revoked' ? '재발급' : '발급'}</button>}
                    {(active || pendingRevoke) && <button type="button" className="btn btn-sm" onClick={() => orRevoke(x.userId)} disabled={pendingRevoke && noMaster}>{pendingRevoke ? '다시 회수' : '회수'}</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// "OpenAI 호환 이름도 넣기" — 켜면 학습자 .env 에 OPENAI_API_KEY·OPENAI_BASE_URL 도 들어간다(이미 쓰는 OPENAI_* 환경 변수가 있으면 서버가 막는다)
function OpenaiCompat() {
  const on = useCourse((s) => s.openaiCompat);
  const setOpenaiCompat = useCourse((s) => s.setOpenaiCompat);
  return (
    <section className="sc">
      <label className="srow" style={{ cursor: 'pointer' }}>
        <span className="k">OpenAI 호환 이름도 넣기</span>
        <span className="v" style={{ gap: 8 }}>
          <input type="checkbox" checked={on} onChange={(e) => setOpenaiCompat(e.target.checked)} />
          <span className="muted" style={{ fontSize: 13 }}>학습자 .env 에 OPENAI_API_KEY · OPENAI_BASE_URL 도 넣어요 (OpenAI SDK 를 그대로 쓸 수 있어요)</span>
        </span>
      </label>
    </section>
  );
}

export default function KeysSection() {
  const keysLoad = useCourse((s) => s.keysLoad);
  useEffect(() => { void keysLoad(); }, [keysLoad]);
  return (
    <div className="sblk">
      <h3 className="ssec">관리 키</h3>
      <section className="sc">
        <KeyRow id="runpod" label="RunPod" />
        <KeyRow id="openrouter" label="OpenRouter" />
      </section>
      <OpenaiCompat />
      <LearnerKeys />
    </div>
  );
}
