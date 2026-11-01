// THIRD_PARTY_NOTICES.md(scripts/third-party-notices.mjs 가 만든 것)를 화면 블록으로. 그 생성기가 쓰는 모양만 안다:
// HTML 주석(건너뜀), # 제목, 문단, - 목록, | 표 |, ```text 코드 블록(~~~~ 도). 글자는 그대로 두고 React 가 이스케이프한다.
export type NoticeBlock =
  | { type: 'h'; level: number; text: string }
  | { type: 'p'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'code'; text: string };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

export function parseNoticesMarkdown(md: string): NoticeBlock[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: NoticeBlock[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (line.startsWith('<!--')) {
      while (i < lines.length && !lines[i].includes('-->')) i++;
      i++;
      continue;
    }
    const fence = /^(```|~~~~)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push({ type: 'code', text: body.join('\n') });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push({ type: 'h', level: h[1].length, text: h[2].trim() });
      i++;
      continue;
    }
    if (line.startsWith('|')) {
      const head = cells(line);
      i += 2; // 구분 줄
      const rows: string[][] = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(cells(lines[i++]));
      out.push({ type: 'table', head, rows });
      continue;
    }
    if (line.startsWith('- ')) {
      const items: string[] = [];
      while (i < lines.length && lines[i].startsWith('- ')) items.push(lines[i++].slice(2).trim());
      out.push({ type: 'list', items });
      continue;
    }
    if (line.trim()) {
      const para: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(#|\||- |```|~~~~|<!--)/.test(lines[i])) para.push(lines[i++].trim());
      out.push({ type: 'p', text: para.join(' ') });
      continue;
    }
    i++;
  }
  return out;
}
