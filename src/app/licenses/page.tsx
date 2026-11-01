import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { PLATFORM_NAME } from '@/lib/brand';
import { parseNoticesMarkdown, type NoticeBlock } from '@/lib/notices-md';

// 오픈소스 라이선스(원본에 없음 — docs/design-notes.md): AXLAB 라이선스(LICENSE·NOTICE) + 서드파티 고지(THIRD_PARTY_NOTICES.md).
// 앱 위치(AXLAB_APP_ROOT — 서버 번들·Docker 이미지가 이 파일들을 담는다)에서 읽는다. 로그인 없이, 네트워크 없이.
export const dynamic = 'force-dynamic';
export const metadata = { title: `오픈소스 라이선스 · ${PLATFORM_NAME}` };

function read(name: string): string {
  const root = resolve(process.env.AXLAB_APP_ROOT || process.cwd());
  try {
    return readFileSync(join(root, name), 'utf8');
  } catch {
    return `(${name} 파일을 찾지 못했어요 — 설치가 온전한지 확인하세요)`;
  }
}

// 표 칸의 [id](#license-id) 링크·http(s) 주소만 링크로, 나머지는 글자 그대로
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\((#license-[0-9a-f]+)\)|(https?:\/\/[^\s|]+)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[2]) out.push(<a key={m.index} href={m[2]}>{m[1]}</a>);
    else out.push(<a key={m.index} href={m[3]} target="_blank" rel="noopener noreferrer">{m[3]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const pre: React.CSSProperties = { margin: 0, padding: 12, background: '#F6F7F9', border: '1px solid #E6E8EC', borderRadius: 8, fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };

function Block({ b }: { b: NoticeBlock }) {
  if (b.type === 'h') {
    // 원문 절은 접어서(수백 개) — 표의 링크가 가리키는 id
    if (b.level === 3 && b.text.startsWith('license-')) return <h3 id={b.text} style={{ margin: '16px 0 4px', fontSize: 13 }} className="mono">{b.text}</h3>;
    if (b.level === 1) return null; // 화면 제목이 따로 있다
    return <h2 style={{ margin: '24px 0 8px', fontSize: 18 }}>{b.text}</h2>;
  }
  if (b.type === 'p') return <p style={{ margin: '6px 0', fontSize: 14, lineHeight: 1.6 }}>{inline(b.text)}</p>;
  if (b.type === 'list') return <ul style={{ margin: '6px 0', paddingLeft: 20, fontSize: 14, lineHeight: 1.6 }}>{b.items.map((t, i) => <li key={i}>{inline(t)}</li>)}</ul>;
  if (b.type === 'table')
    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead><tr>{b.head.map((h, i) => <th key={i} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid #E6E8EC', whiteSpace: 'nowrap' }}>{h}</th>)}</tr></thead>
          <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={{ padding: '4px 8px', borderBottom: '1px solid #F1F2F5', verticalAlign: 'top', overflowWrap: 'anywhere' }}>{inline(c)}</td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  return (
    <details>
      <summary className="muted" style={{ fontSize: 13, cursor: 'pointer', minHeight: 32 }}>원문 보기</summary>
      <pre className="mono" style={pre}>{b.text}</pre>
    </details>
  );
}

export default async function LicensesPage() {
  const blocks = parseNoticesMarkdown(read('THIRD_PARTY_NOTICES.md'));
  return (
    <div className="s-login">
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 24, padding: '40px 16px', background: '#F6F7F9' }}>
        <main style={{ width: '100%', maxWidth: 960, background: '#FFFFFF', border: '1px solid #E6E8EC', borderRadius: 16, padding: '32px 28px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: '-.02em' }}>오픈소스 라이선스</h1>
            <Link className="link-btn" href="/courses" prefetch={false} style={{ display: 'inline-flex', alignItems: 'center' }}>돌아가기</Link>
          </div>
          <h2 style={{ margin: '16px 0 8px', fontSize: 18 }}>{PLATFORM_NAME}</h2>
          <pre className="mono" style={pre}>{read('NOTICE')}</pre>
          <details>
            <summary className="muted" style={{ fontSize: 13, cursor: 'pointer', minHeight: 32 }}>Apache License 2.0 원문 보기</summary>
            <pre className="mono" style={pre}>{read('LICENSE')}</pre>
          </details>
          {blocks.map((b, i) => <Block key={i} b={b} />)}
        </main>
      </div>
    </div>
  );
}
