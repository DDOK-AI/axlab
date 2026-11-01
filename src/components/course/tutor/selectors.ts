// AI 튜터 표시값 (renderVals 3698–3720, 4316–4330) — TutorView와 TutorFab이 같이 쓴다
import type { Person, TutorMsg, TutorSession } from '@/lib/course/types';

export interface TutorPart {
  isCode: boolean;
  isText: boolean;
  text: string;
}
export interface TutorMsgView {
  isAi: boolean;
  isUser: boolean;
  name: string;
  avCls: string;
  init: string;
  time: string;
  parts: TutorPart[];
}

// ``` 로 감싼 부분은 코드 블록
export function toParts(text: string): TutorPart[] {
  return String(text).split('```').map((seg, i) => {
    const code = i % 2 === 1;
    const body = code ? seg.replace(/^[a-z]*\n/, '').replace(/\n$/, '') : seg.replace(/^\n+|\n+$/g, '');
    return { isCode: code, isText: !code && body.trim().length > 0, text: body };
  });
}

export function tutorMsgViews(tSess: TutorSession | null, me: Person): TutorMsgView[] {
  return tSess ? tSess.msgs.map((m: TutorMsg) => ({
    isAi: m.role === 'ai', isUser: m.role !== 'ai',
    name: m.role === 'ai' ? 'AI 튜터' : me.name,
    avCls: m.role === 'ai' ? 'av av-ai' : 'av av-me',
    init: me.init, time: m.time, parts: toParts(m.text)
  })) : [];
}

export function findSession(sessions: TutorSession[], active: string): TutorSession | null {
  return sessions.find((x) => x.id === active) || null;
}
