// 과정 화면(Main) 예시 데이터·상태 타입
import type { PracticePreset } from './practice';

export type Ide = 'jupyter' | 'vscode';
export type Reveal = 'instant' | 'after' | 'never';

export interface Slide {
  kicker: string;
  title: string;
  bullets: string[];
  code: string;
}

// ----- 퀴즈 -----
interface QuestionBase {
  id: string;
  prompt: string;
  explain?: string;
  // 문제에 붙는 이미지·코드 블록
  code?: string;
  image?: string;
  imageAlt?: string;
}
export interface QuestionMc extends QuestionBase {
  type: 'mc';
  options: string[];
  answer: number;
}
export interface QuestionSa extends QuestionBase {
  type: 'sa';
  answer: string;
}
export type Question = QuestionMc | QuestionSa;

export interface Quiz {
  id: string;
  title: string;
  desc: string;
  start: string;
  end: string;
  limit: number;
  attempts: number;
  reveal: Reveal;
  showAnswers: boolean;
  pass: number;
  shuffleQ: boolean;
  shuffleO: boolean;
  visible: boolean;
  questions: Question[];
}
// mkQuiz 입력 (기본값이 채워지기 전)
export type QuizInput = Partial<Quiz> & Pick<Quiz, 'id' | 'title' | 'start' | 'end'>;

export type AnswerValue = number | string;
// 문제 id → 응답. __time = 소요 시간(초)
export interface Answers {
  [qid: string]: AnswerValue | undefined;
  __time?: number;
}

// renderVals의 quizInfo 결과
export interface QuizInfo {
  n: number;
  done: boolean;
  sc: number;
  used: number;
  before: boolean;
  after: boolean;
  open: boolean;
  reveal: boolean;
  canTry: boolean;
  status: string;
  pill: string;
}

// 서버 채점 결과(학습자 본인) — 공개 조건이 맞을 때만 값이 있다(src/server/quizzes.ts)
export interface QuizGraded {
  score: number | null;
  /** 문제 id → 정답 여부 */
  correct: Record<string, boolean> | null;
}
export interface MyQuiz extends QuizGraded {
  /** 제출한 응시 수 */
  used: number;
  /** 마지막으로 제출한 답(__time = 서버가 잰 소요 초) */
  answers: Answers | null;
}
// 강사용 응시 현황 입력 — 학습자마다 마지막 제출 하나
export interface QuizSub {
  userId: string;
  score: number;
  secs: number;
  /** 제출 시각(ms) */
  at: number;
  /** 마감이 지나 서버가 임시 저장 답으로 강제 제출했다 */
  forced: boolean;
}
export interface QuizLearner {
  id: string;
  name: string;
}
// GET /api/courses/<id>/quizzes 응답 — 'staff' 는 퀴즈 관리자(강사·quiz 권한 보조강사)에게만(canManage 는 늘 true).
// quiz 권한 없는 보조강사는 학습자 모양('learner')을 받는다.
export type QuizListView =
  | { role: 'staff'; canManage: boolean; quizzes: Quiz[]; learners: QuizLearner[]; subs: Record<string, QuizSub[]> }
  | { role: 'learner'; quizzes: Quiz[]; mine: Record<string, MyQuiz> };

// 제출 응답(PATCH …/attempts) — score·correct 는 공개 조건이 맞을 때만, quiz 는 학습자용으로 다시 만든 것
export interface QuizSubmitResult extends QuizGraded {
  answers: Answers;
  reveal: boolean;
  used: number;
  /** 마감이 지나 서버가 강제 제출한 결과다(보낸 답은 쓰이지 않았다) */
  forced: boolean;
  quiz: Quiz;
}

export interface QuizStatRow {
  name: string;
  sub: boolean;
  sc: number;
  status: string;
  pillCls: string;
  score: string;
  time: string;
  at: string;
}
export interface QuizStats {
  total: number;
  submitted: number;
  avgText: string;
  submittedText: string;
  rows: QuizStatRow[];
  kpis: { label: string; value: string }[];
}

export interface QMedia {
  hasCode: boolean;
  code: string;
  hasImgUrl: boolean;
  imgUrl: string;
  hasImgPh: boolean;
  imgAlt: string;
}

// 퀴즈 설정 모달 폼
export interface QuizMetaForm {
  mode: 'edit' | 'create';
  title: string;
  desc: string;
  start: string;
  end: string;
  limit: string;
  attempts: string;
  reveal: Reveal;
  pass: string;
  showAnswers: boolean;
  shuffleQ: boolean;
  shuffleO: boolean;
  visible: boolean;
}
// 문제 편집 모달 폼
export interface QuestionForm {
  index: number;
  type: 'mc' | 'sa';
  prompt: string;
  options: string[];
  answer: number;
  text: string;
  explain: string;
  code: string;
  image: string;
  imageAlt: string;
}

// ----- 자료실 -----
export interface FileItem {
  /** 서버 파일 id (src/server/files.ts) */
  id?: string;
  name: string;
  folder?: string;
  kind: string;
  owner: string;
  date: string;
  size: string;
}
export interface PendingFile {
  name: string;
  size: number;
  /** 올릴 파일 (업로드 모달에서 고른 것) */
  file?: File;
}
// GET /api/courses/<id>/files — canManage: 올리기·지우기 권한(강사·자료 권한 보조강사), maxMb: 파일당 크기 상한
export interface FilesView {
  files: FileItem[];
  canManage: boolean;
  maxMb: number;
}
export interface SortState {
  key: 'name' | 'date' | 'size';
  dir: 'asc' | 'desc';
}

// ----- 메시지 -----
// 'me' = 현재 사용자. 서버 소통 자료가 있으면 그 밖의 사람은 서버 사용자 id(store chatPeople),
// 없으면 'a:<email>' = 보조강사, 's:<email|이름>' = 교육생 (data.ts buildPeople)
export type PersonId = string;
export interface Person {
  name: string;
  role: string;
  init: string;
  /** 아바타 색 클래스 접미사 (av-t / av-a / av-me / av-s) */
  av: string;
}
export interface Member {
  who: PersonId;
  sub: string;
}
export interface Channel {
  id: string;
  name: string;
  desc: string;
  unread: number;
  posting?: 'all' | 'staff';
  who?: PersonId;
}
export type Reactions = Record<string, PersonId[]>;
export interface MessageBase {
  id: string;
  who: PersonId;
  time: string;
  text: string;
  file?: string;
  /** 서버 파일 id(첨부) — 내려받기에 쓴다 */
  fileId?: string;
  fileSize?: string;
  fileUrl?: string;
  reactions: Reactions;
}
export type Reply = MessageBase;
export interface Message extends MessageBase {
  replies: Reply[];
}
// 예시 데이터 원형 (normMsg 전)
export interface RawReply {
  who: PersonId;
  time: string;
  text: string;
  file?: string;
  reactions?: Reactions;
}
export interface RawMessage extends RawReply {
  replies?: RawReply[];
}
export type MessageMap = Record<string, Message[]>;

// ----- 소통 서버 모양 (src/server/chat.ts · 소켓 이벤트) -----
// 사람·작성자는 서버 사용자 id. 화면 상태(Message·Channel)로는 store 가 바꾼다(내 id → 'me').
export interface ChatPersonDto {
  id: string;
  name: string;
  role: 'instructor' | 'assistant' | 'learner';
}
export interface ChatFileDto {
  id: string;
  name: string;
  size: number;
}
export interface ChatMessageDto {
  id: string;
  channelId: string;
  authorId: string;
  /** 댓글이면 본 메시지 id */
  parentId: string | null;
  text: string;
  file: ChatFileDto | null;
  /** ms */
  createdAt: number;
  /** 이모지 → 사용자 id 목록 */
  reactions: Record<string, string[]>;
}
export interface ChatChannelDto {
  id: string;
  courseId: string;
  name: string;
  desc: string;
  posting: 'all' | 'staff';
  kind: 'channel' | 'dm';
  /** DM 상대(보는 사람 기준) */
  peerId?: string;
}
// 과정 화면 첫 값(서버 렌더) — 메시지는 채널을 열 때 GET /api/channels/<id>/messages 로 받는다
export interface ChatInit {
  selfId: string;
  people: ChatPersonDto[];
  channels: ChatChannelDto[];
  /** 공지(posting 'staff') 채널에 쓸 수 있다 — 강사, 공지 권한 보조강사 */
  canPostStaff: boolean;
  /** 채널을 만들 수 있다 — 강사·보조강사 */
  canCreateChannel: boolean;
}
export interface ThreadRef {
  ch: string;
  id: string;
}
export interface MentionState {
  q: string;
  at: number;
  idx: number;
}
export interface MentionOpt {
  who: PersonId;
  name: string;
  init: string;
  role: string;
  av: string;
}

// 간단한 마크다운 렌더 결과
export interface MdSeg {
  text: string;
  cls: string;
  isLink: boolean;
  isSpan: boolean;
  href: string;
}
export interface MdBlock {
  isCode: boolean;
  isText: boolean;
  code: string;
  cls: string;
  segs: MdSeg[];
}

// ----- AI 튜터 -----
export interface TutorMsg {
  role: 'user' | 'ai';
  time: string;
  text: string;
}
export interface TutorSession {
  id: string;
  title: string;
  time: string;
  group: string;
  msgs: TutorMsg[];
}
export interface TutorLog {
  id: string;
  who: string;
  title: string;
  at: string;
  msgs: TutorMsg[];
}

// ----- 과정 설정 -----
export type FeatureId = 'slides' | 'practice' | 'quiz' | 'files' | 'chat' | 'tutor';
export type Features = Record<FeatureId, boolean>;
export interface FeatureDef {
  id: FeatureId;
  short: string;
  label: string;
  desc: string;
}
export type PermKey = 'quiz' | 'files' | 'students' | 'notice';
export interface Assist {
  /** 사용자 id (서버 명단) */
  id?: string;
  name: string;
  email: string;
  perms: PermKey[];
}
export interface Student {
  /** 사용자 id (서버 명단) */
  id?: string;
  name: string;
  email: string;
  method: 'account' | 'pin';
  /** 초기 비밀번호 — 서버는 목록에 넣지 않는다. 등록·초기화 응답에서 한 번만 받아 화면 상태로만 둔다 */
  pw?: string;
  status: string;
  last: string;
}
export interface XlRow {
  name: string;
  email: string;
  /** 서버가 읽은 CSV 행 번호(헤더 = 1)와 등록 가능 여부·거부 사유 (src/server/roster.ts RowReason) */
  row?: number;
  ok?: boolean;
  reason?: 'empty' | 'email' | 'name' | 'dup' | 'member' | 'taken' | 'error';
}
/** 실습 패키지 묶음 선택지(src/lib/course/practice.ts 의 고정 버전으로 표기) */
export interface PresetOption {
  v: PracticePreset;
  t: string;
  pkgs: string;
}
export interface EnvRow {
  id: string;
  k: string;
  v: string;
  /** 서버에 저장된 값을 그대로 둔다(값을 아직 받지 않음 — v 는 빈 칸). 저장하면 { name, keep: true } */
  keep?: boolean;
  /** 저장된 값을 서버가 풀 수 없음(서버 비밀값이 바뀜) — 값을 다시 넣어야 한다 */
  lost?: boolean;
  /** 서버에 같은 이름으로 값이 저장돼 있음(이름을 바꾸지 않은 동안) — 값을 적었다 지우면 keep 으로 돌아간다 */
  stored?: boolean;
}
/** GET /api/courses/<id>/keys 의 학습자 한 줄 (src/server/learner-keys.ts LearnerKeyRow) */
export interface OrLearner {
  userId: string;
  name: string;
  /** 발급된 적 없으면 '' */
  last4: string;
  limitUsd: number;
  usageUsd: number;
  state: 'none' | 'active' | 'exhausted' | 'revoked';
}
export interface CsSlide {
  /** 서버 파일 id — 학습 화면은 이 id 로 PDF 를 받는다 */
  id?: string;
  name: string;
  pages: number;
  size: string;
  date: string;
  processing?: boolean;
  /** 'pdf'(기본) | 'html'(샌드박스 iframe — src/server/deck.ts) */
  kind?: 'pdf' | 'html';
  /** HTML 교안의 iframe 주소(보는 사람의 열쇠 포함) */
  url?: string;
}
export interface CsPkg {
  /** 서버 묶음 버전(지우기 때 함께 보낸다 — 그 사이 새 버전이면 서버가 409) */
  version?: number;
  file: string;
  files: number;
  size: string;
  date: string;
  by: string;
}
export interface EnvJob {
  name: string;
  count: number;
  size: number;
  progress: number;
  stage: 'upload' | 'convert';
}
export type KeyTest = 'ok' | 'fail' | null;
export interface KeyState {
  hasKey: boolean;
  last4: string;
  savedAt: string;
  editing: boolean;
  draft: string;
  testing: boolean;
  test: KeyTest;
}
export type KeyId = 'openrouter';
export interface AiSettings {
  model: string;
  monthly: string;
  perUser: string;
  alert: boolean;
}
export interface AiState extends KeyState, AiSettings {
  used: number;
  savedSettings: AiSettings;
}
export type CsTab = 'basic' | 'entry' | 'features' | 'content' | 'env' | 'keys' | 'ai' | 'logs' | 'assist' | 'students' | 'audit';
export type CsGroupId = 'general' | 'tools' | 'keys' | 'tutor' | 'people' | 'audit';
export interface EntryState {
  pin: string;
  pinDraft: string;
  pw: string;
  pwDraft: string;
  enabled: boolean;
  account: boolean;
  /** 서버에 입장 비밀번호가 저장돼 있다(값은 내려오지 않는다) */
  pwSet?: boolean;
}
export interface CsBasic {
  name: string;
  start: string;
  end: string;
  ide: Ide | null;
}
export interface AssistForm {
  name: string;
  email: string;
  /** 새 계정의 초기 비밀번호(강사가 정함). 이미 있는 계정이면 바뀌지 않는다 */
  pw: string;
  perms: Record<PermKey, boolean>;
}
export interface StudentForm {
  name: string;
  email: string;
  pwMode: 'manual';
  pw: string;
}
export interface XlState {
  file: string;
  /** 고른 CSV 파일 내용 — 서버가 읽는다 */
  csv: string;
  /** 서버 확인 중 */
  busy?: boolean;
  rows: XlRow[];
  pwMode: 'same';
  pw: string;
}

// 확인 모달
export interface AskState {
  title: string;
  text: string;
  okLabel: string;
  cancelLabel: string;
  danger: boolean;
  run?: () => void;
}
export interface AskOptions {
  title: string;
  text?: string;
  okLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  run?: () => void;
}
