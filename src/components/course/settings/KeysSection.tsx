'use client';

// 과정 설정 · 관리 키 (RunPod / OpenRouter 관리 키 + 학습자별 OpenRouter 키 발급·회수)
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
  const students = useCourse((s) => s.csStudents);
  const orIssued = useCourse((s) => s.orIssued);
  const patch = useCourse((s) => s.patch);
  const orIssue = useCourse((s) => s.orIssue);
  const orIssueAll = useCourse((s) => s.orIssueAll);
  const orRevoke = useCourse((s) => s.orRevoke);
  const showToast = useCourse((s) => s.showToast);

  const lim = Number(orLimit);
  const names = students.map((x) => x.name || x.email).filter(Boolean);
  const pending = names.filter((n) => !orIssued[n] || orIssued[n].state !== 'active');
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
          <button type="button" className="btn btn-sm btn-primary" onClick={orIssueAll} disabled={cannotIssueAll}>{issueAllLabel}</button>
        </span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="ftable" style={{ minWidth: 600 }}>
          <thead><tr><th scope="col">학습자</th><th scope="col">키</th><th scope="col">사용</th><th scope="col">상태</th><th scope="col"><span className="sr">작업</span></th></tr></thead>
          <tbody>
            {names.map((n) => {
              const it = orIssued[n];
              const active = !!it && it.state === 'active';
              const pct = active ? Math.min(100, Math.round(it.used / lim * 100)) : 0;
              const key = it ? 'sk-or-••••' + it.last4 : '—';
              const usage = active ? '$' + it.used.toFixed(2) + ' / $' + lim.toFixed(2) : '—';
              const status = active ? (pct >= 100 ? '한도 도달' : '사용 중') : (it ? '회수됨' : '미발급');
              const pillCls = active ? (pct >= 100 ? 'pill pill-no' : 'pill pill-ok') : 'pill';
              const issueLabel = it ? '재발급' : '발급';
              return (
                <tr key={n}>
                  <td style={{ fontWeight: 500 }}>{n}</td>
                  <td className="mono muted" style={{ fontSize: 13 }}>{key}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="mono" style={{ fontSize: 13 }}>{usage}</span>
                      {active && <div className="bar" style={{ width: 64 }} aria-hidden="true"><div style={{ height: '100%', width: pct + '%', background: pct >= 80 ? '#D97706' : '#16181D' }}></div></div>}
                    </div>
                  </td>
                  <td><span className={pillCls}>{status}</span></td>
                  <td style={{ textAlign: 'right', padding: '4px 12px', whiteSpace: 'nowrap' }}>
                    {!active && <button type="button" className="btn btn-sm" onClick={() => { orIssue([n]); showToast(n + ' 님에게 키를 발급했어요'); }} disabled={noMaster}>{issueLabel}</button>}
                    {active && <button type="button" className="btn btn-sm" onClick={() => orRevoke(n)}>회수</button>}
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

export default function KeysSection() {
  return (
    <div className="sblk">
      <h3 className="ssec">관리 키</h3>
      <section className="sc">
        <KeyRow id="runpod" label="RunPod" />
        <KeyRow id="openrouter" label="OpenRouter" />
      </section>
      <LearnerKeys />
    </div>
  );
}
