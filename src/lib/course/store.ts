// 과정 화면(Main) 상태 + 동작 — 원본 class Component의 state·메서드를 zustand 스토어로 옮긴 것.
// 동작은 도메인별 모듈(src/lib/course/actions/: shell·quiz·files·chat·settings·roster)에 있고, 여기서 한 스토어로 합친다.
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Tab } from '@/lib/tabs';
import {
  CHANNELS, DEFAULT_CHANNEL, DMS, INITIAL_ATTEMPTS, INITIAL_MSGS, INITIAL_RESULTS, QUIZZES,
  TUTOR_SESSIONS, makeMe, normAll
} from './data';
import type {
  AiState, Answers, AnswerValue, AskOptions, AskState, Assist, AssistForm, Channel, ChatInit, CsBasic, CsGroupId, CsPkg,
  CsSlide, CsTab, EntryState, EnvJob, EnvRow, FeatureId, Features, FileItem, FilesView, Ide, KeyId, KeyState,
  MentionState, MessageBase, MessageMap, OrLearner, PendingFile, Person, PersonId, QuestionForm, Quiz,
  QuizGraded, QuizLearner, QuizListView, QuizMetaForm, QuizSub, SortState, Student, StudentForm, ThreadRef, TutorSession, XlState
} from './types';
import { createCtx } from './actions/ctx';
import { shellActions } from './actions/shell';
import { quizActions, quizState } from './actions/quiz';
import { filesActions } from './actions/files';
import { chatActions, chatPeopleOf, toChannelState } from './actions/chat';
import { envState, materialsPkg, settingsActions, type EnvItemDto, type MaterialsDto, type PracticeDto } from './actions/settings';
import type { PracticePreset } from './practice';
import { rosterActions } from './actions/roster';
import { labActions, labState, type LabBackend, type LabStatus } from './actions/lab';
import { auditActions, auditState, type LoadStatus } from './actions/audit';
import type { AuditFilter, AuditItemDto, LabOpenDto } from '@/lib/audit';
import type { LabMineEvent, MyLab, SeatDto, SeatUpdate } from '@/lib/seats';
import type { LabObservedEvent } from '@/lib/socket-client';

export { selectMentionOpts, selectPeople } from './actions/people';
export { selectLabPane, type LabBackend, type LabPaneView, type LabStatus } from './actions/lab';

export type ViewerRole = 'student' | 'staff';
export type SplitRatio = '50:50' | '40:60' | '60:40';
export type PdfRatio = '16:9' | '4:3' | 'A4 세로';
export type LearnMode = 'split' | 'slides' | 'practice';
export type QuizView = 'list' | 'take' | 'result' | 'edit';

// 원본 data-props (디자인 도구의 화면 옵션)
export interface CourseProps {
  viewerRole: ViewerRole;
  courseIde?: Ide;
  splitRatio?: SplitRatio;
  sidebarOpen?: boolean;
  pdfRatio?: PdfRatio;
  // 실습 환경 iframe 주소 (서버가 정한다 — 비면 원본 자리표시 상자)
  labUrls?: Partial<Record<Ide, string>>;
}
// 서버에서 읽은 과정 값(스토어 초기값). 입장 비밀번호는 내려오지 않는다 — 저장돼 있는지(pwSet)만.
export interface CourseInit {
  name: string;
  /** 'YYYY-MM-DD' */
  start: string;
  end: string;
  features: Features;
  entry: { pin: string; enabled: boolean; account: boolean; pwSet: boolean };
}
// PATCH /api/courses/<id> 응답의 과정 모양 (src/server/courses.ts Course)
export interface CourseDto {
  name: string;
  startDate: string;
  endDate: string;
  pin: string | null;
  pinEnabled: boolean;
  accountEnabled: boolean;
  hasEntryPassword: boolean;
  features: Features;
  ide: Ide;
}
export interface CreateCourseStoreOpts extends CourseProps {
  initialTab: Tab;
  /** 세션 쿠키의 표시 이름 (없으면 '사용자') */
  viewerName?: string;
  /** 표시 이름을 스스로 바꿀 수 있는지(강사·보조강사 본인 계정 — 서버가 정함, PATCH /api/me) */
  canEditName?: boolean;
  /** 과정 감사 기록을 볼 수 있는지(그 과정 강사만 — 서버가 정함) */
  canViewAudit?: boolean;
  /** 과정 설정을 저장할 수 있는지(그 과정 강사만 — 서버가 정함). 보조강사는 환경 변수를 못 보고 실습 설정은 읽기만 */
  canEditCourse?: boolean;
  /** 과정 id — 설정 저장 API 에 쓴다 */
  courseId?: string;
  course?: CourseInit;
  /** 서버 명단(강사·students 권한 보조강사에게만) — 비밀번호는 없다 */
  members?: { students: Student[]; assists: Assist[] };
  /** 서버 퀴즈 목록(GET /api/courses/<id>/quizzes 와 같은 모양) — 학습자에게는 정답이 공개 조건일 때만 들어 있다 */
  quiz?: QuizListView;
  /** 서버 자료 목록(GET /api/courses/<id>/files 와 같은 모양) */
  files?: FilesView;
  /** 과정 교안 PDF (없으면 null) */
  slide?: CsSlide | null;
  /** 소통 첫 값(사람·채널·내 권한) — 있으면 소켓(src/lib/socket-client.ts)으로 주고받는다 */
  chat?: ChatInit;
  /** 실습 방식: 'url' = LAB_IFRAME_URL(labUrls), 'client' = 교육생 PC client(내 착석) */
  labBackend?: LabBackend;
  /** 내 착석(이 과정) — 없으면 실습 칸에 client 실행 안내 */
  myLab?: MyLab | null;
  /** 강사 자리 대시보드 첫 값(강사·보조강사에게만) */
  seats?: SeatDto[];
  /** 과정 환경 변수 이름·값 있음(강사에게만 — 값은 "값 보기"로 따로 받는다) */
  env?: EnvItemDto[];
  /** 실습 패키지 설정(강사·보조강사 — 보조강사는 읽기만) */
  practice?: PracticeDto;
  /** 지금 실습 자료 묶음(강사·보조강사 — GET /api/courses/<id>/materials 와 같은 모양, 없으면 null) */
  materials?: MaterialsDto | null;
}

// 자료 목록의 파일 (서버 목록 + 이 화면에서 올린 파일이 맨 앞에 붙는다)
export type UploadItem = FileItem;
// <input type=file>의 files 또는 드롭한 파일 목록
export type FileListLike = ArrayLike<File> | null | undefined;
// 원본 startDrag가 쓰는 이벤트 모양 (React/DOM 포인터 이벤트 모두 맞는다)
export type DragStartEvent = { target: EventTarget | null; preventDefault(): void };
// 키 이벤트 모양 (React/DOM 키 이벤트 모두 맞는다)
export type KeyEventLike = {
  key: string; shiftKey?: boolean; isComposing?: boolean; nativeEvent?: { isComposing?: boolean }; keyCode?: number;
  preventDefault(): void; stopPropagation(): void;
};

export interface CourseState {
  /** 원본 this.props (읽기 전용) */
  readonly props: Readonly<CourseProps>;
  /** 현재 사용자 (세션 이름에서 만든다). 메시지의 who 'me' = 이 사람 */
  me: Person;
  /** 환경 설정에서 표시 이름을 바꿀 수 있는지(서버가 정함) */
  readonly canEditName: boolean;
  /** 과정 설정 "감사 기록" 탭을 보일지(강사만 — 보조강사는 서버가 403) */
  readonly canViewAudit: boolean;
  /** 과정 설정을 저장할 수 있는지(강사만) */
  readonly canEditCourse: boolean;
  /** 과정 id (읽기 전용) — 교안 PDF 주소 등 */
  readonly courseId: string;

  // ---- 셸·학습 ----
  navOpen: boolean;
  tab: Tab;
  mode: LearnMode;
  page: number;
  instructorPage: number;
  zoom: number;
  split: number;
  dragging: boolean;

  // ---- 퀴즈 ----
  quizView: QuizView;
  ask: AskState | null;
  edTab: 'q' | 'stats';
  quizId: string | null;
  qIndex: number;
  draftAns: Record<string, Answers>;
  results: Record<string, Answers>;
  confirmOpen: boolean;
  quizzes: Quiz[];
  quizPage: number;
  qm: QuizMetaForm | null;
  qe: QuestionForm | null;
  preview: boolean;
  previewAns: Answers;
  attempts: Record<string, number>;
  /** 서버가 채점한 내 결과(학습자) */
  graded: Record<string, QuizGraded>;
  /** 서버가 퀴즈 관리 화면 자료(정답·응시 현황)를 보냈다 — 강사·퀴즈 관리 권한 보조강사 */
  quizManage: boolean;
  /** 강사용 응시 현황 입력(서버) */
  quizLearners: QuizLearner[];
  quizSubs: Record<string, QuizSub[]>;
  /** 진행 중인 응시(서버) — 미리 풀어보기는 null */
  attemptId: string | null;
  takeStart: number;
  now: number;
  /** 결과 화면에서 보고 있는 문제 (원본 constructor에는 없고 나중에 생김) */
  rIndex: number;

  // ---- 자료실 ----
  fileView: 'list' | 'card';
  q: string;
  uploads: UploadItem[];
  /** 서버가 정한 자료 올리기·지우기 권한(강사·자료 권한 보조강사) */
  filesManage: boolean;
  /** 파일당 크기 상한(MB, 서버 AXLAB_MAX_UPLOAD_MB) */
  maxUploadMb: number;
  sort: SortState;
  meMenu: boolean;
  prefsOpen: boolean;
  prefs: { notifyMsg: boolean; notifyQuiz: boolean; sound: boolean };
  uploadOpen: boolean;
  pending: PendingFile[];
  dragOver: boolean;

  // ---- 메시지 ----
  channels: Channel[];
  dms: Channel[];
  chModal: 'channel' | 'dm' | null;
  newChName: string;
  newChDesc: string;
  newChPost: 'all' | 'staff';
  dmQuery: string;
  channel: string;
  visited: Record<string, boolean>;
  draft: string;
  messages: MessageMap;
  threadOf: ThreadRef | null;
  replyDraft: string;
  pickerFor: string | null;
  /** 원본 constructor에는 없고 나중에 생김 */
  emojiOpen: boolean;
  mention: MentionState | null;
  /** 서버 소통: 내 사용자 id(메시지 작성자가 이 id 면 'me') */
  chatSelfId: string;
  /** 서버 소통: 과정 사람(나 제외, 키 = 사용자 id) — 없으면 명단(csAssist·csStudents)으로 만든다 */
  chatPeople: Record<PersonId, Person> | null;
  /** 공지(posting 'staff') 채널에 새 글을 쓸 수 있다 */
  chatCanPostStaff: boolean;
  /** 기록을 받아 둔 채널 */
  chatLoaded: Record<string, boolean>;

  // ---- AI 튜터 ----
  tutorSessions: TutorSession[];
  tutorActive: string;
  tutorDraft: string;
  tutorTyping: boolean;
  /** 원본 constructor에는 없고 나중에 생김 */
  fabOpen: boolean;

  // ---- 과정 설정 ----
  courseName: string;
  ideOverride: Ide | null;
  sharing: boolean;
  ai: AiState;
  envRows: EnvRow[];
  envSaved: string;
  envShow: Record<string, boolean>;
  keys: Record<KeyId, KeyState>;
  orLimit: string;
  orLearners: OrLearner[];
  /** 학습자 .env 에 OPENAI_API_KEY·OPENAI_BASE_URL 도 넣기 */
  openaiCompat: boolean;
  logWho: string;
  logQ: string;
  logOpen: string | null;
  csTab: CsTab;
  /** 그룹별 마지막 하위 탭 (원본 constructor에는 없고, 쓰기만 하고 읽지 않음) */
  csLast: Partial<Record<CsGroupId, CsTab>>;
  csBasic: CsBasic;
  csSlide: CsSlide | null;
  csPkg: CsPkg | null;
  envJob: EnvJob | null;
  /** 저장된 실습 패키지(묶음·직접 추가). IDE 는 ide() */
  practice: { preset: PracticePreset; extra: string[] };
  /** 고치는 중인 값(null = 저장된 값 그대로). extra 는 textarea 글자 그대로 */
  rtDraft: { preset: PracticePreset | null; extra: string | null };
  entry: EntryState;
  features: Features;
  csAssist: Assist[];
  csStudents: Student[];
  stQuery: string;
  csModal: 'assist' | 'student' | 'excel' | 'resetPw' | null;
  // 비밀번호 초기화 대상과 강사가 입력한 새 비밀번호
  pwReset: { st: Student | null; pw: string };
  asForm: AssistForm;
  stForm: StudentForm;
  xl: XlState;
  toast: string;

  // ---- 실습(실습 칸·자리 대시보드) ----
  readonly labBackend: LabBackend;
  labMine: MyLab | null;
  /** 실습 칸 iframe 주소(티켓 포함 — 한 번 쓰면 끝이라 실습 칸이 새로 뜨면 다시 받는다) */
  labUrl: string | null;
  labStatus: LabStatus;
  /** 새 실습 주소를 받을 때마다 +1 — 실습 칸 iframe 의 key(같은 실습 화면에서 주소만 티켓 없는 것으로 바뀌어도 다시 열지 않게) */
  labFrame: number;
  /** 지금 내 실습을 보고 있는 강사·보조강사 이름 */
  labObservers: string[];
  /** 자리 대시보드(강사·보조강사) */
  seats: SeatDto[];
  /** '보기' 모달 */
  /** url null = 자리가 끊겨 오프라인 표시(다시 붙으면 새 티켓) */
  seatView: { labId: string; url: string | null; origin: string | null } | null;

  // ---- 감사 기록 ----
  /** 과정 설정 "감사 기록"(강사) — 최신순, next = 다음 쪽 커서 */
  audit: { items: AuditItemDto[]; next: string | null; status: LoadStatus };
  auditFilter: AuditFilter;
  /** 사람 필터 목록(사용자 id → 이름) — 한 번이라도 본 사람 */
  auditActors: Record<string, string>;
  /** 학습 화면 "내 실습 칸을 연 기록" */
  labOpens: { open: boolean; status: LoadStatus; items: LabOpenDto[] };
}

// 폼 객체 상태 (renderVals setForm 대상)
type FormKey = 'csBasic' | 'entry' | 'asForm' | 'stForm' | 'xl';

export interface CourseActions {
  // ---- 공통 ----
  /** 원본 this.setState(patch) 그대로 (인라인 핸들러용) */
  patch(p: Partial<CourseState>): void;
  /** 원본 componentWillUnmount: 타이머·드래그 정리 */
  dispose(): void;
  /** 바깥을 누르면 스레드 패널·반응 선택창·내 메뉴·이모지 창을 닫는다 */
  onOutsidePointer(target: Element): void;
  /** Esc: 열린 창을 하나씩 닫는다 */
  onEscape(): void;
  ide(): Ide;
  /** 원본 toast(msg) — 상태 필드 toast와 이름이 겹쳐 이름을 바꿨다 */
  showToast(msg: string): void;
  askThen(o: AskOptions): void;
  guardLeave(go: () => void): void;
  myId(): PersonId;

  // ---- 셸 (추가) ----
  goTab(t: Tab): void;
  toggleNav(): void;
  setMode(m: LearnMode): void;
  toggleShare(): void;
  setForm<K extends FormKey>(key: K, patch: Partial<CourseState[K]>): void;
  askOk(): void;
  askCancel(): void;
  modalEscape(): void;
  openHelp(): void;
  logout(): void;

  // ---- 학습 ----
  startDrag(e: DragStartEvent): void;
  dividerKey(e: KeyEventLike): void;
  zoomIn(): void;
  zoomOut(): void;
  prevPage(): void;
  nextPage(): void;
  goInstructor(): void;

  // ---- 퀴즈 ----
  startQuiz(id: string, preview?: boolean): Promise<void>;
  refreshQuizzes(): Promise<void>;
  viewResult(id: string): void;
  stopTimer(): void;
  tick(): void;
  setAnswer(qid: string, v: AnswerValue): void;
  /** 응시 중 문제 이동(이동할 때 답을 임시 저장한다) */
  goQ(i: number): void;
  /** 응시 중 답을 서버에 임시 저장(마감이 지나면 서버가 이 답으로 강제 제출한다) */
  saveDraft(): Promise<void>;
  submitQuiz(): Promise<void>;
  curQuiz(): Quiz | undefined;
  manageQuiz(id: string): void;
  openQuizMeta(mode: 'edit' | 'create'): void;
  qmSet(patch: Partial<QuizMetaForm>): void;
  qmError(qm: QuizMetaForm | null): string;
  qmValid(qm: QuizMetaForm | null): boolean;
  saveQuizMeta(): Promise<void>;
  setVisible(v: boolean): Promise<void>;
  blankQ(): QuestionForm;
  openQEdit(idx: number): void;
  qeSet(patch: Partial<QuestionForm>): void;
  qeValid(qe: QuestionForm | null): boolean;
  saveQ(more: boolean): Promise<void>;
  deleteQ(idx: number): Promise<void>;
  backToList(): void;
  trySubmit(): void;
  removeQuiz(id: string): void;
  takeKey(e: KeyEventLike): void;

  // ---- 자료실 ----
  addPending(list: FileListLike): void;
  doUpload(): void;
  openFile(f: { name: string; id?: string }): void;
  removeFile(f: FileItem): void;
  downloadFile(f: Pick<FileItem, 'id' | 'name'>): void;
  sortBy(key: SortState['key'], firstDir: SortState['dir']): void;

  // ---- 메시지 ----
  /** 소켓 연결(과정 화면이 마운트될 때). 끊으면 dispose 가 닫는다 */
  connectChat(): void;
  /** 채널 기록 받기(GET /api/channels/<id>/messages) */
  loadChannel(id: string): Promise<void>;
  /** 지금 채널(또는 parentId 의 스레드)에 보낸다 — 서버가 msg:new 로 돌려줘야 화면에 붙는다 */
  post(msg: { text?: string; fileId?: string; parentId?: string; channelId?: string }): Promise<boolean>;
  insertText(t: string): void;
  pickMention(name: string): void;
  sendMsg(): void;
  mutateMsg(ch: string, id: string, parentId: string | null, fn: (m: MessageBase) => MessageBase): void;
  toggleReact(ch: string, id: string, parentId: string | null, emoji: string): void;
  sendReply(): void;
  createChannel(): Promise<void>;
  goChannel(id: string): void;
  openDm(who: PersonId, sub?: string): Promise<void>;
  openMsgFile(file: string, fileId?: string): void;
  composerInput(el: HTMLTextAreaElement): void;
  composerKey(e: KeyEventLike): void;
  attachFile(f: File | null | undefined): Promise<void>;

  // ---- AI 튜터 ----
  newTutor(): void;
  sendTutor(text?: string): void;
  openFab(): void;

  // ---- 과정 설정 ----
  addPdf(list: FileListLike): void;
  uploadMaterials(list: FileListLike): Promise<void>;
  addAssist(): Promise<void>;
  addStudent(): Promise<void>;
  registerExcel(): Promise<void>;
  setFeature(id: FeatureId, on: boolean): Promise<void>;
  saveBasic(): Promise<void>;
  entryToggle(v: boolean): Promise<void>;
  entryToggleAccount(v: boolean): Promise<void>;
  entryCopyPin(): void;
  entryRegenPin(): Promise<void>;
  entrySave(): Promise<void>;
  removeSlide(): void;
  removePkg(): void;
  setRuntimeIde(ide: Ide): Promise<void>;
  setRuntimeDraft(patch: Partial<{ preset: PracticePreset; extra: string }>): void;
  saveRuntime(): Promise<void>;
  setAi(patch: Partial<AiState>): void;
  aiRunTest(): void;
  aiSaveKey(): void;
  aiStartEdit(): void;
  aiCancelEdit(): void;
  aiRemoveKey(): void;
  aiSaveSettings(): void;
  setKey(id: KeyId, patch: Partial<KeyState>): void;
  keyRunTest(id: KeyId): void;
  keySaveKey(id: KeyId): void;
  keyStartEdit(id: KeyId): void;
  keyCancelEdit(id: KeyId): void;
  keyRemove(id: KeyId): void;
  envSetRow(id: string, patch: Partial<EnvRow>): void;
  envAdd(): void;
  envRemove(id: string): void;
  envToggleShow(id: string): Promise<void>;
  envRevert(): void;
  envSave(): Promise<void>;
  keysLoad(): Promise<void>;
  setOpenaiCompat(on: boolean): Promise<void>;
  orIssue(userIds: string[] | 'all'): Promise<void>;
  orIssueAll(): Promise<void>;
  orRevoke(userId: string): void;
  removeAssist(a: Assist): void;
  resetStudentPw(st: Student): void;
  setResetPw(pw: string): void;
  confirmResetPw(): Promise<void>;
  removeStudent(st: Student): void;
  openAssist(): void;
  openStudent(): void;
  openExcel(): void;
  pickXlFile(f: File | null | undefined): Promise<void>;

  // ---- 실습 ----
  /** 내 착석의 실습 티켓을 받아 실습 칸 주소로 */
  loadMyLab(): Promise<void>;
  /** 실습 칸 iframe 이 열렸다(티켓을 썼다) — 다시 뜰 때 티켓 없이 */
  labFrameLoaded(): void;
  /** 실습 화면이 403(실습 출처의 거절 알림) — 티켓 없는 주소를 버리고 새 티켓 한 번(5분에 한 번까지), 아니면 다시 열기 화면 */
  labDenied(): Promise<void>;
  setMyLab(lab: MyLab | null): void;
  applyLabMine(e: LabMineEvent): void;
  labObserved(e: LabObservedEvent): void;
  labObservedEnd(e: LabObservedEvent): void;
  setSeats(list: SeatDto[]): void;
  applySeatUpdate(u: SeatUpdate): void;
  /** 새 탭에서 편집 */
  openSeat(labId: string): Promise<void>;
  /** 모달에서 보기 */
  viewSeat(labId: string): Promise<void>;
  closeSeatView(): void;
  /** 자리 폐기(확인 뒤 DELETE /api/courses/<id>/seats/<labId>) — 교육생은 join 을 다시 실행해 페어링해야 한다 */
  revokeSeat(seat: SeatDto): void;

  // ---- 감사 기록 ----
  /** 감사 기록 읽기(more = 다음 쪽 붙이기) */
  loadAudit(more?: boolean): Promise<void>;
  /** 필터를 바꾸고 처음부터 다시 읽는다 */
  setAuditFilter(p: Partial<AuditFilter>): void;
  /** 지금 필터의 CSV 내려받기 주소 */
  auditCsvUrl(): string;
  /** 내 실습 칸을 연 기록 열기/닫기(열 때 새로 읽는다) */
  toggleLabOpens(): Promise<void>;
}

export type CourseStore = CourseState & CourseActions;
export type CourseStoreApi = StoreApi<CourseStore>;

// ---- 렌더 계산에서 여러 곳이 쓰는 파생값 (renderVals 앞부분) ----
export function selectTabOn(s: CourseStore): Record<Tab, boolean> {
  const F = s.features;
  return { learn: F.slides || F.practice, quiz: F.quiz, files: F.files, chat: F.chat, tutor: F.tutor, seats: s.props.viewerRole === 'staff', settings: s.props.viewerRole === 'staff' };
}
// 꺼진 탭이면 켜진 첫 탭을 보여 준다
export function selectTabEff(s: CourseStore): Tab {
  const tabOn = selectTabOn(s);
  return tabOn[s.tab] ? s.tab : ((['learn', 'quiz', 'files', 'chat', 'tutor', 'seats', 'settings'] as Tab[]).find((t) => tabOn[t]) || 'settings');
}
export function selectModeEff(s: CourseStore): LearnMode {
  const F = s.features;
  return !F.slides ? 'practice' : (!F.practice ? 'slides' : s.mode);
}

export function createCourseStore(opts: CreateCourseStoreOpts): CourseStoreApi {
  const props: Readonly<CourseProps> = Object.freeze({
    viewerRole: opts.viewerRole, courseIde: opts.courseIde, splitRatio: opts.splitRatio,
    sidebarOpen: opts.sidebarOpen, pdfRatio: opts.pdfRatio, labUrls: opts.labUrls
  });

  return createStore<CourseStore>()((set, get) => {
    const ratio = String(props.splitRatio || '50:50').split(':').map(Number);
    const isStaff = props.viewerRole === 'staff';
    // 소통: 서버 값이 있으면 그 채널·DM, 없으면 기본 채널 구조(메시지 없음)
    const chatPeople = opts.chat ? chatPeopleOf(opts.chat) : null;
    const chatChannels = opts.chat && chatPeople
      ? opts.chat.channels.filter((c) => c.kind === 'channel').map((c) => toChannelState(c, chatPeople))
      : CHANNELS.map((c) => Object.assign({}, c));
    const chatDms = opts.chat && chatPeople ? opts.chat.channels.filter((c) => c.kind === 'dm').map((c) => toChannelState(c, chatPeople)) : DMS.slice();
    const firstChannel = opts.chat
      ? ((chatChannels.find((c) => c.name === '질문-답변') || chatChannels[0] || { id: '' }).id)
      : DEFAULT_CHANNEL;

    const state: CourseState = {
      props: props,
      courseId: opts.courseId || '',
      me: makeMe(opts.viewerName || '', isStaff),
      canEditName: !!opts.canEditName,
      canViewAudit: !!opts.canViewAudit,
      canEditCourse: !!opts.canEditCourse,
      navOpen: !!props.sidebarOpen,
      // 원본 기본값은 'learn'이고, 라우트의 탭으로 시작한다
      tab: opts.initialTab, mode: 'split', page: 1, instructorPage: 1, zoom: 1,
      split: Math.round((ratio[0] / (ratio[0] + ratio[1])) * 100), dragging: false,
      quizView: 'list', ask: null, edTab: 'q', quizId: null, qIndex: 0, draftAns: {}, results: Object.assign({}, INITIAL_RESULTS), confirmOpen: false,
      quizzes: QUIZZES.slice(), quizPage: 1, qm: null, qe: null, preview: false, previewAns: {},
      attempts: Object.assign({}, INITIAL_ATTEMPTS), graded: {}, quizManage: false, quizLearners: [], quizSubs: {}, attemptId: null, takeStart: 0, now: 0, rIndex: 0,
      fileView: 'list', q: '', uploads: opts.files ? opts.files.files.slice() : [], filesManage: !!opts.files?.canManage, maxUploadMb: opts.files?.maxMb ?? 200, sort: { key: 'date', dir: 'desc' },
      meMenu: false, prefsOpen: false, prefs: { notifyMsg: true, notifyQuiz: true, sound: false },
      uploadOpen: false, pending: [], dragOver: false,
      channels: chatChannels, dms: chatDms, chModal: null, newChName: '', newChDesc: '', newChPost: 'all', dmQuery: '',
      channel: firstChannel, visited: { [firstChannel]: true }, draft: '', messages: opts.chat ? {} : normAll(INITIAL_MSGS), threadOf: null, replyDraft: '', pickerFor: null,
      emojiOpen: false, mention: null,
      chatSelfId: opts.chat ? opts.chat.selfId : '', chatPeople: chatPeople, chatCanPostStaff: opts.chat ? opts.chat.canPostStaff : isStaff, chatLoaded: {},
      tutorSessions: TUTOR_SESSIONS.slice(), tutorActive: '', tutorDraft: '', tutorTyping: false,
      fabOpen: false,
      courseName: opts.course?.name ?? '', ideOverride: null, sharing: false,
      ai: { hasKey: false, last4: '', savedAt: '', editing: false, draft: '', testing: false, test: null, model: 'balanced', monthly: '3000', perUser: '30', alert: true, used: 0, savedSettings: { model: 'balanced', monthly: '3000', perUser: '30', alert: true } },
      ...envState(opts.env),
      keys: {
        openrouter: { hasKey: false, last4: '', savedAt: '', editing: false, draft: '', testing: false, test: null }
      },
      orLimit: '5', orLearners: [], openaiCompat: false,
      logWho: 'all', logQ: '', logOpen: null,
      csTab: 'basic', csLast: {}, csBasic: { name: opts.course?.name ?? '', start: opts.course?.start ?? '', end: opts.course?.end ?? '', ide: null },
      // 교안·실습 자료는 서버 값 (없으면 설정 화면은 '올리기' 상태로 보인다)
      csSlide: opts.slide ?? null, csPkg: opts.materials ? materialsPkg(opts.materials) : null, envJob: null,
      practice: opts.practice ? { preset: opts.practice.preset, extra: opts.practice.extra.slice() } : { preset: 'base', extra: [] },
      rtDraft: { preset: null, extra: null },
      // PIN·입장 비밀번호는 강사가 정한다 (빈 값으로 시작)
      // 서버는 입장 비밀번호를 돌려주지 않는다 — pw 는 이 화면에서 저장한 직후에만 안다(pwSet = 저장돼 있음)
      entry: opts.course
        ? { pin: opts.course.entry.pin, pinDraft: opts.course.entry.pin, pw: '', pwDraft: '', enabled: opts.course.entry.enabled, account: opts.course.entry.account, pwSet: opts.course.entry.pwSet }
        : { pin: '', pinDraft: '', pw: '', pwDraft: '', enabled: true, account: true },
      features: opts.course ? Object.assign({}, opts.course.features) : { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true },
      csAssist: opts.members ? opts.members.assists.slice() : [], csStudents: opts.members ? opts.members.students.slice() : [], stQuery: '', csModal: null, pwReset: { st: null, pw: '' },
      asForm: { name: '', email: '', pw: '', perms: { quiz: true, files: true, students: false, notice: true } },
      stForm: { name: '', email: '', pwMode: 'manual', pw: '' },
      xl: { file: '', csv: '', rows: [], pwMode: 'same', pw: '' },
      toast: '',
      ...labState(opts),
      ...auditState()
    };
    if (opts.quiz) Object.assign(state, quizState(opts.quiz));

    const ctx = createCtx(set, get, opts, props);
    const actions: CourseActions = {
      ...shellActions(ctx),
      ...quizActions(ctx),
      ...filesActions(ctx),
      ...chatActions(ctx),
      ...settingsActions(ctx),
      ...rosterActions(ctx),
      ...labActions(ctx),
      ...auditActions(ctx),
    };

    return Object.assign(state, actions);
  });
}
