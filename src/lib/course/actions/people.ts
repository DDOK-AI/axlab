// 사람 목록 셀렉터(소통·멘션) — store.ts 가 다시 내보낸다.
import { ME_ID, buildPeople, mentionOptions } from '../data';
import type { Assist, MentionOpt, Person, PersonId, Student } from '../types';
import type { CourseState, CourseStore } from '../store';

// 사람 목록 = 나 + 보조강사 + 수강생 (원본 예시 P 대신). 입력이 같으면 같은 객체를 돌려준다(셀렉터용).
let _peopleCache: { me: Person; a: Assist[]; st: Student[]; cp: Record<PersonId, Person> | null; out: Record<PersonId, Person> } | null = null;
// 서버 소통 자료가 있으면 나 + 과정 사람(chatPeople, 키 = 사용자 id).
export function selectPeople(s: Pick<CourseState, 'me' | 'csAssist' | 'csStudents' | 'chatPeople'>): Record<PersonId, Person> {
  const c = _peopleCache;
  if (c && c.me === s.me && c.a === s.csAssist && c.st === s.csStudents && c.cp === s.chatPeople) return c.out;
  const out = s.chatPeople ? Object.assign({ [ME_ID]: s.me }, s.chatPeople) : buildPeople(s.me, s.csAssist, s.csStudents);
  _peopleCache = { me: s.me, a: s.csAssist, st: s.csStudents, cp: s.chatPeople, out: out };
  return out;
}
export function selectMentionOpts(s: CourseStore): MentionOpt[] {
  return mentionOptions(s.mention, s.myId(), selectPeople(s));
}
