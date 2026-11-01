// 과정 화면(Main) 초기값 + 순수 함수 (원본 Main.dc.html 상단 const)
// 예시 데이터는 모두 비웠다(2026-10-30). 빈 배열/객체는 백엔드 API 응답으로 채울 자리다.
import { kstHm, kstStamp, parseKst, toKstInput } from '@/lib/time';
import type {
  Answers, AnswerValue, Assist, Channel, EnvRow, FeatureDef, FileItem, ImageOption, KeyId,
  MdBlock, MdSeg, MentionOpt, MentionState, Message, MessageBase, MessageMap, OrIssue, PermKey, Person,
  PersonId, QMedia, Question, Quiz, QuizGraded, QuizInfo, QuizInput, QuizLearner, QuizStatRow, QuizStats, QuizSub, RawMessage, Reactions, Reply,
  Reveal, Slide, Student, TutorLog, TutorSession
} from './types';

// 교안 쪽 (서버가 PDF를 변환해 내려준다 — 지금은 비어 있다)
export const SLIDES: Slide[] = [];

export const QUIZZES: Quiz[] = [];
export const QUIZ_PAGE = 9;
// 문제에 붙는 이미지·코드 블록
export function retryReason(z: Quiz, k: QuizInfo): string {
  if (k.canTry) return z.attempts ? '남은 응시 ' + (z.attempts - k.used) + '회' : '응시 횟수 제한 없음';
  if (!k.open) return '응시 기간이 끝나 재응시할 수 없어요';
  if (z.attempts === 1) return '재응시가 허용되지 않은 퀴즈예요';
  return '응시 횟수를 모두 썼어요 (' + k.used + '/' + z.attempts + '회)';
}
export function retryLabel(z: Quiz, k: QuizInfo): string {
  if (k.canTry) return z.attempts ? '재응시 · 남은 ' + (z.attempts - k.used) + '회' : '재응시';
  if (!k.open) return '응시 기간 종료';
  if (z.attempts === 1) return '재응시 불가';
  return '응시 횟수 소진';
}
// 강사용: 퀴즈 응시 현황 — 서버의 학습자 명단(learners) + 학습자마다 마지막 제출(subs, 서버가 채점한 점수)로 만든다.
export function quizStats(z: Quiz, learners: QuizLearner[], lastSubs: QuizSub[], now: number | Date): QuizStats {
  const n = z.questions.length;
  const startMs = ms(z.start);
  const endMs = ms(z.end);
  const nowMs_ = typeof now === 'number' ? now : now.getTime();
  const begun = n > 0 && z.visible && nowMs_ >= startMs;
  const closed = nowMs_ > endMs;
  const byUser = new Map(lastSubs.map((x) => [x.userId, x]));
  const rows = learners.map((st): QuizStatRow => {
    const res = byUser.get(st.id);
    const sub = !!res;
    const sc = res ? res.score : 0;
    const mins = res && res.secs ? Math.max(1, Math.round(res.secs / 60)) : 0;
    return {
      name: st.name, sub: sub, sc: sc,
      status: sub ? '제출' : (begun && !closed ? '미응시' : (closed ? '미제출' : '응시 전')),
      pillCls: sub ? 'pill pill-ok' : (closed ? 'pill pill-no' : 'pill'),
      score: sub ? sc + ' / ' + n : '—', time: sub ? mins + '분' : '—',
      at: res ? fmtDT(localDT(res.at)) : '—'
    };
  });
  const subs = rows.filter((r) => r.sub);
  const avg = subs.length && n ? Math.round(subs.reduce((a, r) => a + r.sc, 0) / subs.length / n * 100) : 0;
  const pass = z.pass ? subs.filter((r) => n && r.sc / n * 100 >= z.pass).length : null;
  return {
    total: rows.length, submitted: subs.length, avgText: subs.length ? avg + '점' : '—',
    submittedText: subs.length + '/' + rows.length,
    rows: rows.sort((a, b) => (Number(b.sub) - Number(a.sub)) || a.name.localeCompare(b.name)),
    kpis: [
      { label: '응시', value: subs.length + ' / ' + rows.length + '명' },
      { label: '평균 점수', value: subs.length ? avg + '점' : '—' },
      { label: '통과', value: pass === null ? '기준 없음' : pass + '명' },
      { label: '미응시', value: (rows.length - subs.length) + '명' }
    ]
  };
}
export function staffStatus(z: Quiz, k: QuizInfo): string {
  if (!z.visible) return '비공개';
  if (k.n === 0) return '작성 중';
  if (k.before) return '예정';
  if (k.after) return '마감';
  return '진행 중';
}
export function staffPill(z: Quiz, k: QuizInfo): string {
  if (!z.visible || k.n === 0 || k.before) return 'pill';
  if (k.after) return 'pill pill-ok';
  return 'pill pill-blue';
}
export function qMedia(q: Pick<Question, 'code' | 'image' | 'imageAlt'>): QMedia {
  const img = q.image || '';
  return {
    hasCode: !!q.code, code: q.code || '',
    hasImgUrl: !!img && img !== 'placeholder', imgUrl: img !== 'placeholder' ? img : '',
    hasImgPh: img === 'placeholder', imgAlt: q.imageAlt || '문제 이미지'
  };
}
export const INITIAL_ATTEMPTS: Record<string, number> = {};
export const INITIAL_RESULTS: Record<string, Answers> = {};

export const FILES: FileItem[] = [];

// 제품 기본 채널 (구조). 메시지는 서버에서 받는다.
export const CHANNELS: Channel[] = [
  { id: 'notice', name: '공지사항', desc: '강사·보조강사 공지', unread: 0, posting: 'staff' },
  { id: 'qna', name: '질문-답변', desc: '수업 중 막힌 부분을 질문하세요', unread: 0 },
  { id: 'free', name: '자유', desc: '자유롭게 이야기 나누는 채널', unread: 0 }
];
export const DEFAULT_CHANNEL = 'qna';
export const DMS: Channel[] = [];
export const INITIAL_MSGS: Record<string, RawMessage[]> = {};

// ----- 과정 설정 (강사 전용) -----
export const FEATURES: FeatureDef[] = [
  { id: 'slides', short: '교', label: '교안', desc: '학습 화면 왼쪽에 PDF 교안을 보여 줘요' },
  { id: 'practice', short: '실', label: '실습', desc: '학습 화면에 실습 환경(Jupyter·VS Code)을 열어요' },
  { id: 'quiz', short: '평', label: '평가', desc: '퀴즈를 만들고 응시해요' },
  { id: 'files', short: '자', label: '자료', desc: '파일을 올리고 내려받는 자료 메뉴' },
  { id: 'chat', short: '소', label: '소통', desc: '채널과 DM으로 대화해요' },
  { id: 'tutor', short: 'AI', label: 'AI 튜터', desc: 'AI 챗' }
];
export const PERM_LABEL: Record<PermKey, string> = { quiz: '퀴즈 관리', files: '교안·자료 업로드', students: '교육생 관리', notice: '공지 작성' };
export const CS_ASSIST: Assist[] = [];
export const CS_STUDENTS: Student[] = [];
// 실습 환경 = 편집기 + 이미지를 한 번에 고른다
export const IMAGE_OPTIONS: ImageOption[] = [
  { v: 'jupyter-data', ide: 'jupyter', t: 'Jupyter · Python 3.11 데이터 분석', pkgs: 'pandas 2.2 · numpy 2.0 · matplotlib 3.9 · seaborn 0.13' },
  { v: 'jupyter-ml', ide: 'jupyter', t: 'Jupyter · Python 3.11 머신러닝', pkgs: 'scikit-learn 1.5 · pandas 2.2 · numpy 2.0 · matplotlib 3.9' },
  { v: 'jupyter-base', ide: 'jupyter', t: 'Jupyter · Python 3.11 기본', pkgs: 'pip · ipykernel' },
  { v: 'vscode-web', ide: 'vscode', t: 'VS Code · Python 3.11 웹 크롤링', pkgs: 'requests · beautifulsoup4 · selenium' },
  { v: 'vscode-base', ide: 'vscode', t: 'VS Code · Python 3.11 기본', pkgs: 'pip · ruff · pytest' }
];
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 초기 비밀번호는 강사가 직접 정한다(자동 생성 없음) — 최소 길이만 둔다
export const MIN_PW = 6;
// 이미 다른 과정에서 쓰고 있는 PIN (중복 확인용 — 서버가 확인해야 한다)
export const TAKEN_PINS: string[] = [];
export function genPin(used: string[]): string {
  let p: string;
  do { p = String(Math.floor(100000 + Math.random() * 900000)); } while (used.indexOf(p) >= 0);
  used.push(p);
  return p;
}

// ----- AI 튜터 -----
// .env 안내 (학습자 실습 환경 프로젝트 폴더에 .env로 만들어진다)
export const ENV_SAMPLE = '# 학습자 실습 환경의 프로젝트 폴더에 .env 파일로 만들어져요\n# 이름=값 형식으로 한 줄에 하나씩 적어요\n';
export const ENV_ROWS: EnvRow[] = [];
export const ENV_RESERVED = ['PATH', 'HOME', 'USER', 'SHELL', 'PWD', 'LANG', 'PYTHONPATH', 'JUPYTER_TOKEN', 'OPENROUTER_API_KEY'];
// 학습자별 OpenRouter 키 발급 현황 (서버에서 받는다)
export const OR_ISSUED: Record<string, OrIssue> = {};
// 강사용: 학습자 AI 튜터 대화 기록 (서버에서 받는다)
export const TUTOR_LOGS: TutorLog[] = [];
export const TUTOR_SESSIONS: TutorSession[] = [];
export const TUTOR_SUGGEST: string[] = [];
// AI 튜터 서버가 붙기 전 자리표시 답변 (원본의 기본 답변 문구)
export function tutorReply(q: string): string {
  void q;
  return '[AI 튜터 답변 영역 — 실제 서비스에서는 모델 응답이 표시돼요]';
}

export const ZOOMS = [0.75, 1, 1.25, 1.5, 2];
export const EMOJIS = ['👍', '❤️', '😂', '🎉', '👀', '🙏', '🔥', '✅', '👏', '🙌', '💯', '🤔', '😮', '😢', '😅', '😊', '😍', '🥳', '😎', '🙂', '😭', '🤯', '😴', '🫡', '💪', '👌', '✌️', '🤝', '👋', '☝️', '💡', '📌', '📎', '📝', '⏰', '🚀', '⭐', '❓', '❗', '⚠️', '🐛', '☕'];
// 간단한 마크다운: 블록(문단·목록·인용·코드) + 인라인(굵게·기울임·취소선·코드·링크·멘션)
export function mdInline(text: string, names: string[]): MdSeg[] {
  const out: MdSeg[] = [];
  const nameRe = names.filter(Boolean).slice().sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  const re = new RegExp('(`[^`]+`)|(\\*\\*[^*]+\\*\\*)|(~~[^~]+~~)|(\\*[^*\\s][^*]*\\*)|(_[^_\\s][^_]*_)|(\\[[^\\]]+\\]\\(https?:\\/\\/[^)\\s]+\\))|(https?:\\/\\/[^\\s)]+)' + (nameRe ? '|(@(?:' + nameRe + '))' : ''), 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (t: string, cls?: string, href?: string) => { if (t) out.push({ text: t, cls: cls || '', isLink: !!href, isSpan: !href, href: href || '' }); };
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index));
    const t = m[0];
    if (m[1]) push(t.slice(1, -1), 'md-code mono');
    else if (m[2]) push(t.slice(2, -2), 'md-b');
    else if (m[3]) push(t.slice(2, -2), 'md-s');
    else if (m[4] || m[5]) push(t.slice(1, -1), 'md-i');
    else if (m[6]) { const k = t.indexOf(']('); push(t.slice(1, k), '', t.slice(k + 2, -1)); }
    else if (m[7]) push(t, '', t);
    else if (m[8]) push(t, 'md-at');
    last = m.index + t.length;
  }
  push(text.slice(last));
  return out.length ? out : [{ text: '', cls: '', isLink: false, isSpan: true, href: '' }];
}
export function mdBlocks(text: string, names: string[]): MdBlock[] {
  const blocks: MdBlock[] = [];
  const lines = String(text).split('\n');
  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    if (/^```/.test(ln.trim())) {
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { buf.push(lines[i]); i += 1; }
      i += 1;
      blocks.push({ isCode: true, isText: false, code: buf.join('\n'), cls: '', segs: [] });
      continue;
    }
    let cls = 'md-p';
    let body = ln;
    let mm: RegExpExecArray | null;
    if ((mm = /^\s*[-*•]\s+(.*)$/.exec(ln))) { cls = 'md-li'; body = mm[1]; }
    else if ((mm = /^\s*(\d+)[.)]\s+(.*)$/.exec(ln))) { cls = 'md-ol'; body = mm[2]; blocks.push({ isCode: false, isText: true, cls: cls, code: '', segs: [{ text: mm[1] + '.', cls: 'md-num', isLink: false, isSpan: true, href: '' }].concat(mdInline(body, names)) }); i += 1; continue; }
    else if ((mm = /^>\s?(.*)$/.exec(ln))) { cls = 'md-q'; body = mm[1]; }
    else if ((mm = /^#{1,3}\s+(.*)$/.exec(ln))) { cls = 'md-h'; body = mm[1]; }
    else if (!ln.trim()) { cls = 'md-gap'; body = ''; }
    blocks.push({ isCode: false, isText: true, cls: cls, code: '', segs: mdInline(body, names) });
    i += 1;
  }
  return blocks;
}
let MSG_UID = 1;
export function newId(): string { return 'm' + (MSG_UID++); }
export function normMsg(m: RawMessage & Partial<Pick<MessageBase, 'fileSize' | 'fileUrl'>>): Message {
  return Object.assign({ reactions: {} as Reactions, replies: [] as Reply[] }, m, {
    id: newId(),
    replies: (m.replies || []).map((r): Reply => Object.assign({ reactions: {} as Reactions }, r, { id: newId() }))
  });
}
export function normAll(map: Record<string, RawMessage[]>): MessageMap {
  const o: MessageMap = {};
  Object.keys(map).forEach((k) => { o[k] = map[k].map(normMsg); });
  return o;
}

export function mmss(sec: number): string {
  const v = Math.max(0, sec);
  return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
}
export function durText(sec: number): string {
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return (m ? m + '분 ' : '') + r + '초';
}
export function limitOf(z: Pick<Quiz, 'limit'>): number { return z.limit == null ? 10 : z.limit; }
// 상태 표시 기준 시각 = 지금 (원본은 2026-10-28T15:00 고정)
export function nowMs(): number { return Date.now(); }
// 'YYYY-MM-DDTHH:mm' 은 KST 벽시계 시각(src/lib/time.ts) — 서버·브라우저 시간대와 무관
export function ms(s: string): number { return parseKst(s); }
// ms → 'YYYY-MM-DDTHH:mm'(KST, fmtDT 입력 모양)
export function localDT(t: number): string { return toKstInput(t); }
export function fmtDT(s: string): string {
  if (!s) return '';
  const p = s.split('T');
  const d = p[0].split('-');
  return Number(d[1]) + '월 ' + Number(d[2]) + '일 ' + (p[1] || '').slice(0, 5);
}
export function mkQuiz(o: QuizInput): Quiz {
  return Object.assign({ desc: '', limit: 10, attempts: 1, reveal: 'instant' as Reveal, showAnswers: true, pass: 0, shuffleQ: false, shuffleO: false, visible: true, questions: [] as Question[] }, o);
}
export const REVEAL_TEXT: Record<Reveal, string> = { instant: '제출 즉시', after: '응시 기간 종료 후', never: '공개하지 않음' };

export function hhmm(): string { return kstHm(Date.now()); }
export function fmtSize(b: number): string {
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
  if (b >= 1024) return Math.round(b / 1024) + ' KB';
  return b + ' B';
}
export function kindOf(name: string): string {
  const ext = (String(name).split('.').pop() || '').toUpperCase();
  return ext.slice(0, 5) || 'FILE';
}
export function norm(v: unknown): string {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/^(df|pd)\./, '').replace(/\(.*\)$/, '');
}
export function isAnswered(q: Question, v: AnswerValue | undefined): boolean {
  return q.type === 'mc' ? typeof v === 'number' : String(v || '').trim().length > 0;
}
export function isCorrect(q: Question, v: AnswerValue | undefined): boolean {
  return q.type === 'mc' ? v === q.answer : norm(v) === norm(q.answer);
}
export function grade(quiz: Quiz, ans: Answers): number {
  return quiz.questions.reduce((n: number, q) => n + (isCorrect(q, ans[q.id]) ? 1 : 0), 0);
}

// ----- 아래는 원본 renderVals() 안에 있던 순수 계산을 여러 곳에서 쓰려고 꺼낸 것 -----

// 퀴즈 상태 계산 (renderVals의 quizInfo)
// graded(학습자) = 서버가 채점한 내 결과. 있으면 점수는 그 값을 쓰고, 서버가 아직 공개하지 않았으면(score null) 공개 전으로 본다.
// 없으면(스태프 미리보기) 화면의 답으로 채점한다.
export function quizInfo(z: Quiz, results: Record<string, Answers>, attempts: Record<string, number>, graded?: Record<string, QuizGraded>): QuizInfo {
  const n = z.questions.length;
  const done = !!results[z.id];
  const g = graded ? graded[z.id] : undefined;
  const sc = done ? (g ? (g.score ?? 0) : grade(z, results[z.id])) : 0;
  const used = attempts[z.id] || 0;
  const NOW = nowMs();
  const before = NOW < ms(z.start);
  const after = NOW > ms(z.end);
  const open = !before && !after;
  const reveal = (z.reveal === 'instant' || (z.reveal === 'after' && after)) && !(g && g.score === null);
  const canTry = z.visible && n > 0 && open && (z.attempts === 0 || used < z.attempts);
  let status = '응시 가능';
  let pill = 'pill pill-blue';
  if (!z.visible) { status = '비공개'; pill = 'pill'; }
  else if (n === 0) { status = '작성 중'; pill = 'pill'; }
  else if (before) { status = '예정'; pill = 'pill'; }
  else if (done) { status = reveal ? sc + ' / ' + n : '제출 완료'; pill = 'pill pill-ok'; }
  else if (after) { status = '기한 지남'; pill = 'pill pill-no'; }
  else if (ms(z.end) - NOW < 86400000) { status = '마감 임박'; pill = 'pill pill-warn'; }
  return { n: n, done: done, sc: sc, used: used, before: before, after: after, open: open, reveal: reveal, canTry: canTry, status: status, pill: pill };
}

// 한글 조합 중인 키 입력인지 (Enter 처리 전에 확인)
export function isComposing(e: { isComposing?: boolean; nativeEvent?: { isComposing?: boolean }; keyCode?: number }): boolean {
  return !!(e.isComposing || (e.nativeEvent && e.nativeEvent.isComposing) || e.keyCode === 229);
}

// 2026.10.28 15:00:00 형식 시각
export function stamp(): string { return kstStamp(Date.now()); }

// OpenRouter 학습자 키 끝 4자리 (프로토타입용)
export function gen4(): string {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let o = '';
  for (let i = 0; i < 4; i++) o += c.charAt(Math.floor(Math.random() * c.length));
  return o;
}

// 관리 키 카드 정의 (renderVals keyV)
export const KEY_CARDS: Record<KeyId, { label: string; pattern: RegExp; removeText: string }> = {
  runpod: { label: 'RunPod 관리 키', pattern: /^[A-Za-z0-9_-]{16,}$/, removeText: '삭제하면 새 실습 환경을 만들 수 없어요. 이미 켜진 환경은 그대로예요.' },
  openrouter: { label: 'OpenRouter 관리 키', pattern: /^sk-or-[A-Za-z0-9_-]{12,}$/, removeText: '삭제하면 학습자 키를 새로 발급하거나 회수할 수 없어요. 이미 발급한 키는 그대로 쓸 수 있어요.' }
};
// AI 튜터 API 키 형식 (renderVals aiV.runTest)
export const AI_KEY_RE = /^sk-[A-Za-z0-9_-]{16,}$/;

// @ 멘션 후보 (renderVals mentionOpts — 원본 식 그대로, 사람 목록은 selectPeople로 만든다)
export function mentionOptions(mention: MentionState | null | undefined, myId: PersonId, people: Record<PersonId, Person>): MentionOpt[] {
  if (!mention) return [];
  const keys = Object.keys(people);
  return keys
    .filter((k) => k !== myId && people[k].name.indexOf(mention.q) === 0 || (k !== myId && mention.q === ''))
    .filter((k, i, arr) => arr.indexOf(k) === i && k !== myId)
    .map((k) => ({ who: k, name: people[k].name, init: people[k].init, role: people[k].role || '학습자', av: people[k].av }))
    .slice(0, 6);
}

// ----- 사람 목록 (예시 P/MEMBERS 대신 — 현재 사용자 + 보조강사 + 교육생) -----
export const ME_ID: PersonId = 'me';
export const DEFAULT_NAME = '사용자';
export function initialOf(name: string): string { return (String(name || '').trim().charAt(0)) || '?'; }
export function makeMe(name: string, isStaff: boolean): Person {
  const n = String(name || '').trim() || DEFAULT_NAME;
  // 아바타 색: 강사 본인은 원본 강사(av-t), 학습자 본인은 원본 나(av-me)
  return { name: n, role: isStaff ? '강사' : '', init: initialOf(n), av: isStaff ? 't' : 'me' };
}
export function assistId(a: Assist): PersonId { return 'a:' + (a.email || a.name); }
export function studentId(s: Student): PersonId { return 's:' + (s.email || s.name); }
export function buildPeople(me: Person, assists: Assist[], students: Student[]): Record<PersonId, Person> {
  const out: Record<PersonId, Person> = { [ME_ID]: me };
  assists.forEach((a) => { const n = a.name || a.email; if (n && n !== me.name) out[assistId(a)] = { name: n, role: '보조강사', init: initialOf(n), av: 'a' }; });
  students.forEach((s) => { const n = s.name || s.email; if (n && n !== me.name) out[studentId(s)] = { name: n, role: '', init: initialOf(n), av: 's' }; });
  return out;
}
// 이름을 정규식에 넣을 때 (사용자 입력이라 특수문자가 올 수 있다)
export function escapeRe(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
