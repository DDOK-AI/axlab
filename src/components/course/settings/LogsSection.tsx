'use client';

// 과정 설정 · 튜터 대화 기록 (학습자 AI 튜터 대화 열람)
import { Fragment } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { TUTOR_LOGS } from '@/lib/course/data';

// renderVals logV.toParts2 — ``` 로 나눠 글/코드 조각으로
const toParts = (text: string) => String(text).split('```').map((seg, i) => {
  const code = i % 2 === 1;
  const body = code ? seg.replace(/^[a-z]*\n/, '').replace(/\n$/, '') : seg.replace(/^\n+|\n+$/g, '');
  return { isCode: code, isText: !code && body.trim().length > 0, text: body };
});

const WHOS: string[] = [];
TUTOR_LOGS.forEach((g) => { if (WHOS.indexOf(g.who) < 0) WHOS.push(g.who); });
const WHO_OPTIONS = [{ v: 'all', t: '모든 학습자' }].concat(WHOS.map((w) => ({ v: w, t: w })));

export default function LogsSection() {
  const logWho = useCourse((s) => s.logWho);
  const logQ = useCourse((s) => s.logQ);
  const logOpen = useCourse((s) => s.logOpen);
  const patch = useCourse((s) => s.patch);

  const q = logQ.trim().toLowerCase();
  const list = TUTOR_LOGS.filter((g) => (logWho === 'all' || g.who === logWho) && (!q || (g.title + ' ' + g.msgs.map((m) => m.text).join(' ')).toLowerCase().indexOf(q) >= 0));
  const cur = list.find((g) => g.id === logOpen) || list[0] || null;

  return (
    <div className="sblk">
      <h3 className="ssec">대화 기록</h3>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <select className="field" aria-label="학습자" style={{ width: 'auto', minWidth: 150, minHeight: 40 }} value={logWho} onChange={(e) => patch({ logWho: e.target.value, logOpen: null })}>
          {WHO_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
        </select>
        <input className="field" type="search" aria-label="대화 검색" placeholder="검색" value={logQ} onChange={(e) => patch({ logQ: e.target.value, logOpen: null })} style={{ flex: 1, minWidth: 180, minHeight: 40 }} />
      </div>
      <div className="log-wrap">
        <div className="sc log-list">
          {list.map((g) => {
            const isCur = !!cur && cur.id === g.id;
            return (
              <button key={g.id} type="button" className={'log-item' + (isCur ? ' is-cur' : '')} onClick={() => patch({ logOpen: g.id })} aria-current={isCur ? 'true' : undefined}>
                <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><strong style={{ fontSize: 14, fontWeight: 600 }}>{g.who}</strong><span className="mono muted" style={{ fontSize: 11 }}>{g.at}</span></span>
                <span style={{ fontSize: 13, color: '#3A404C', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.title}</span>
              </button>
            );
          })}
          {list.length === 0 && <p className="shint" style={{ margin: 0, padding: 20, textAlign: 'center' }}>없음</p>}
        </div>
        <div className="sc log-view">
          {cur && (
            <>
              <div className="shead"><strong style={{ fontSize: 14, fontWeight: 600 }}>{cur.title}</strong><span className="shint">{cur.who} · <span className="mono">{cur.at}</span></span></div>
              <div style={{ padding: '8px 0', overflowY: 'auto' }}>
                {cur.msgs.map((m, i) => {
                  const isAi = m.role === 'ai';
                  return (
                    <div key={i} className="log-msg">
                      <div className={isAi ? 'av av-ai' : 'av av-s1'} aria-hidden="true">{isAi ? 'AI' : cur.who.charAt(0)}</div>
                      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ fontSize: 13 }}><strong style={{ fontWeight: 600 }}>{isAi ? 'AI 튜터' : cur.who}</strong> <span className="muted mono" style={{ fontSize: 11 }}>{m.time}</span></span>
                        {toParts(m.text).map((pt, j) => (
                          <Fragment key={j}>
                            {pt.isText && <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{pt.text}</p>}
                            {pt.isCode && <pre className="q-code mono">{pt.text}</pre>}
                          </Fragment>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
