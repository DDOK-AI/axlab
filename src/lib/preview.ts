// 파일 미리보기 종류 — 서버(src/server/file-preview.ts)와 화면(미리보기 열기)이 같은 확장자 목록을 쓴다.
// 서버는 여기에 더해 앞부분 바이트까지 확인해 안전한 것만 inline 으로 보낸다. PDF 는 서버가 inline 으로 주지 않고
// 화면이 받아 pdf.js 로 그린다(받는 길은 내려받기와 같다).
export type PreviewKind = 'image' | 'pdf' | 'text';
export const IMAGE_EXT_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const TEXT_EXT: ReadonlySet<string> = new Set(['txt', 'md', 'csv', 'tsv', 'log', 'json', 'yaml', 'yml', 'py', 'sql', 'ini', 'toml']);

export function previewKindOf(name: string): PreviewKind | null {
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (ext in IMAGE_EXT_MIME) return 'image';
  if (ext === 'pdf') return 'pdf';
  return TEXT_EXT.has(ext) ? 'text' : null;
}
