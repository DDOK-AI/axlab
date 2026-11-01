'use client';

// 원본 마크업의 <div class="md"> 블록 — mdBlocks 결과를 그대로 span/a로 그린다 (innerHTML 미사용)
import type { MdBlock } from '@/lib/course/types';

export default function Markdown({ md }: { md: MdBlock[] }) {
  return (
    <div className="md">
      {md.map((bl, i) => (
        bl.isCode ? (
          <pre key={i} className="code-blk mono">{bl.code}</pre>
        ) : bl.isText ? (
          <div key={i} className={bl.cls}>
            {bl.segs.map((g, j) => (
              g.isLink ? (
                <a key={j} className="md-a" href={g.href} target="_blank" rel="noopener">{g.text}</a>
              ) : g.isSpan ? (
                <span key={j} className={g.cls}>{g.text}</span>
              ) : null
            ))}
          </div>
        ) : null
      ))}
    </div>
  );
}
