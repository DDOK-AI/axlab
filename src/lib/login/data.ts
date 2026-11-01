// 원본: design/source/Login.dc.html 의 상단 const (닉네임 단어 목록은 설정값)

export const ADJ: readonly string[] = ['용감한', '조용한', '반짝이는', '느긋한', '씩씩한', '다정한', '호기심 많은', '부지런한', '엉뚱한', '명랑한', '침착한', '재빠른', '상냥한', '튼튼한', '수줍은', '신나는', '똑똑한', '포근한', '당당한', '유쾌한'];
export const ANIMALS: readonly string[] = ['수달', '고양이', '여우', '판다', '펭귄', '고래', '다람쥐', '부엉이', '토끼', '거북이', '코알라', '돌고래', '햄스터', '너구리', '사슴', '알파카', '하마', '기린', '미어캣', '라쿤'];
// 이미 같은 과정에서 쓰고 있는 닉네임. 실제로는 서버에서 중복을 확인해야 한다(지금은 비어 있다).
export const TAKEN: readonly string[] = [];

export function makeNick(avoid: readonly string[]): string {
  const total = ADJ.length * ANIMALS.length;
  for (let tries = 0; tries < total; tries++) {
    const n = ADJ[Math.floor(Math.random() * ADJ.length)] + ' ' + ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
    if (TAKEN.indexOf(n) < 0 && avoid.indexOf(n) < 0) return n;
  }
  return ADJ[0] + ' ' + ANIMALS[0] + ' ' + Math.floor(Math.random() * 90 + 10);
}
