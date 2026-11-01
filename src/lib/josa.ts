// 조사 고르기 — 마지막 글자가 한글 음절이면 받침으로 고르고, 아니면(영문·숫자·기호·빈 값) 둘 다 적는다('을(를)').
// 감사 기록 한 줄(과정·자료·퀴즈·자리 이름 뒤)처럼 이름이 사용자 입력인 문장에 쓴다.
export type JosaPair = '을/를' | '이/가' | '은/는';

const HANGUL_FIRST = 0xac00;
const HANGUL_LAST = 0xd7a3;

/** 받침 있음 true, 없음 false, 한글 음절이 아니면 null */
export function hasBatchim(word: string): boolean | null {
  const s = word.trimEnd();
  if (!s) return null;
  const code = s.codePointAt(s.length - 1)!;
  if (code < HANGUL_FIRST || code > HANGUL_LAST) return null;
  return (code - HANGUL_FIRST) % 28 !== 0;
}

/** word 뒤에 붙일 조사만('을' · '를' · '을(를)') */
export function josa(word: string, pair: JosaPair): string {
  const [withB, without] = pair.split('/');
  const b = hasBatchim(word);
  return b === null ? `${withB}(${without})` : b ? withB : without;
}
