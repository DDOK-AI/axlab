// PDF 는 여기에 없다 — 화면이 받아 pdf.js 로 그린다(브라우저 내장 뷰어는 sandbox 문서에서 막힌다).
// 파일 미리보기: 브라우저가 안에서 보여 줘도 안전한 종류만 가린다.
// 종류는 저장된 클라이언트 MIME 이 아니라 앞부분 바이트(매직)와 확장자가 함께 맞을 때만 정한다.
// SVG·HTML 같은 스크립트가 될 수 있는 것은 어떤 이름이어도 여기에 오지 않는다(내려받기만).

export const PREVIEW_TEXT_MAX = 1024 * 1024;
export const PREVIEW_HEAD_BYTES = 16;
// 미리보기 응답에 붙이는 머리글: 문서 안에서 아무것도 실행·불러오지 못하게 한다
export const PREVIEW_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";

import { IMAGE_EXT_MIME, TEXT_EXT } from '@/lib/preview';

export type PreviewType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'text/plain';

function magicOf(head: Buffer): string | null {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

// 이미지는 확장자와 매직이 같은 종류일 때(size 는 디스크 실제 크기), 텍스트는 확장자가 목록에 있고 앞부분에 NUL 이 없을 때(본문 디코딩은 부르는 쪽).
export function detectPreview(name: string, head: Buffer, size: number): PreviewType | null {
  const ext = extOf(name);
  const byExt = IMAGE_EXT_MIME[ext];
  if (byExt) return magicOf(head) === byExt ? (byExt as PreviewType) : null;
  if (TEXT_EXT.has(ext)) {
    if (size > PREVIEW_TEXT_MAX || head.includes(0)) return null;
    return 'text/plain';
  }
  return null;
}

// UTF-8 로 읽히지 않으면 null(내려받기로 돌린다). BOM 은 뗀다.
export function decodeUtf8(buf: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}
