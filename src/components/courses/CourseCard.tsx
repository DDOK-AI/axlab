// 원본: design/source/Courses.dc.html — <sc-for list="{{courses}}"> 카드 하나
import type { CSSProperties } from 'react';
import Link from 'next/link';

export interface CourseCardVals {
  id: string;
  title: string;
  cardCls: string;
  status: string;
  pillCls: string;
  period: string;
  meta: string;
  canEnter: boolean;
  isUpcoming: boolean;
  href: string;
  opensAt: string;
  progressText: string;
  barStyle: CSSProperties;
  hasNext: boolean;
  next: string;
  hasUnread: boolean;
  unread: number;
  enterLabel: string;
  aria: string;
}

export default function CourseCard({ c }: { c: CourseCardVals }) {
  return (
    <>
      {c.canEnter && (
        <Link className={c.cardCls} href={c.href} aria-label={c.aria}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className={c.pillCls}>{c.status}</span>
            {c.hasUnread && <span className="badge">새 메시지 {c.unread}</span>}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700, lineHeight: 1.35 }}>{c.title}</h2>
            <span className="muted" style={{ fontSize: 13 }}>{c.period}</span>
            <span className="muted" style={{ fontSize: 13 }}>{c.meta}</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span className="muted">진도</span><strong style={{ fontWeight: 600 }}>{c.progressText}</strong>
            </div>
            <div className="bar" aria-hidden="true"><div style={c.barStyle}></div></div>
          </div>
          {c.hasNext && (
            <div className="next"><span className="muted" style={{ fontSize: 12 }}>다음 일정</span><span style={{ fontWeight: 500 }}>{c.next}</span></div>
          )}
          <div style={{ marginTop: 'auto', display: 'flex', justifyContent: 'flex-end' }}>
            <span className="enter">{c.enterLabel}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg>
            </span>
          </div>
        </Link>
      )}
      {c.isUpcoming && (
        <div className="ccard is-muted">
          <div><span className={c.pillCls}>{c.status}</span></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700, lineHeight: 1.35, color: '#454B57' }}>{c.title}</h2>
            <span className="muted" style={{ fontSize: 13 }}>{c.period}</span>
            <span className="muted" style={{ fontSize: 13 }}>{c.meta}</span>
          </div>
          <div style={{ marginTop: 'auto' }} className="next">
            <span className="muted" style={{ fontSize: 12 }}>입장 가능</span>
            <span style={{ fontWeight: 500 }}>{c.opensAt}</span>
          </div>
        </div>
      )}
    </>
  );
}
