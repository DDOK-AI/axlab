'use client';

// 원본: Main.dc.html 925–941 (퀴즈 관리 · 응시 현황)
import type { QuizStats } from '@/lib/course/types';

export default function QuizManageStats({ stats }: { stats: QuizStats }) {
  return (
    <>
      <div className="kpi-row">
        {stats.kpis.map((k) => (
          <div key={k.label} className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 2 }}><span className="muted" style={{ fontSize: 12 }}>{k.label}</span><strong style={{ fontSize: 20, fontWeight: 600 }}>{k.value}</strong></div>
        ))}
      </div>
      <div className="card" style={{ overflowX: 'auto' }}>
        <table className="ftable" style={{ minWidth: 560 }}>
          <thead><tr><th scope="col">수강생</th><th scope="col">상태</th><th scope="col">점수</th><th scope="col">소요 시간</th><th scope="col">제출 시각</th></tr></thead>
          <tbody>
            {stats.rows.map((r, i) => (
              <tr key={i + ':' + r.name}><td style={{ fontWeight: 500 }}>{r.name}</td><td><span className={r.pillCls}>{r.status}</span></td><td className="mono">{r.score}</td><td className="mono muted">{r.time}</td><td className="mono muted" style={{ fontSize: 13 }}>{r.at}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
