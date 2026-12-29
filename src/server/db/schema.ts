import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { Features, Ide, Reveal } from '@/lib/course/types';
import type { PracticePreset } from '@/lib/course/practice';
import type { LabBackend, RunpodCloud, RunpodPersistence, RunpodScheduleEntry } from '@/lib/runpod';

// 도메인 테이블의 userId 컬럼은 text 이며 users 테이블 FK 는 없다.

const id = () =>
  text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const createdAt = () =>
  integer('created_at')
    .notNull()
    .$defaultFn(() => Date.now());

export type SlideKind = 'pdf' | 'html';
export type MemberRole = 'instructor' | 'assistant' | 'learner';
export type MemberPerms = Array<'quiz' | 'files' | 'students' | 'notice'>;

export const courses = sqliteTable('courses', {
  id: id(),
  name: text('name').notNull(),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  pin: text('pin').unique(),
  entryPasswordHash: text('entry_password_hash'),
  pinEnabled: integer('pin_enabled', { mode: 'boolean' }).notNull().default(false),
  accountEnabled: integer('account_enabled', { mode: 'boolean' }).notNull().default(false),
  features: text('features', { mode: 'json' }).$type<Features>(),
  ide: text('ide').$type<Ide>(),
  // 과정 교안(files.id, folder 'slides'). 과정마다 하나 — 새로 올리면 이전 파일을 지운다(src/server/files.ts)
  slideFileId: text('slide_file_id'),
  // 교안 종류: 'pdf'(pdf.js 로 그림) | 'html'(.html 하나 또는 index.html 이 든 .zip — 샌드박스 iframe, src/server/deck.ts)
  slideKind: text('slide_kind').$type<SlideKind>(),
  // 실습 패키지(src/server/practice.ts): 묶음 이름 + 직접 추가한 PEP 508 요구사항 줄
  practicePreset: text('practice_preset').$type<PracticePreset>().notNull().default('base'),
  practiceExtra: text('practice_extra', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
  // 학습자 .env 에 OPENAI_API_KEY·OPENAI_BASE_URL 도 넣기(F2 옵션, 기본 끔) — 켜져 있으면 OPENAI_* 는 과정 환경 변수 예약 이름
  openaiCompat: integer('openai_compat', { mode: 'boolean' }).notNull().default(false),
  // 실습 방식: 'client'(교육생 PC 터널) | 'runpod'(RunPod 파드 — src/server/runpod/settings.ts)
  labBackend: text('lab_backend').$type<LabBackend>().notNull().default('client'),
  createdAt: createdAt(),
});

// 과정 환경 변수(src/server/course-env.ts). 값은 secrets.ts 로 암호화(AAD = courseId:env:name). position = 화면 순서.
export const courseEnv = sqliteTable(
  'course_env',
  {
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    valueEnc: text('value_enc').notNull(),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.courseId, t.name] })],
);

// 실습 자료 묶음(src/server/materials.ts) — 과정마다 최신 하나만(이전 tar.gz 는 지운다). 지워도 행은 남긴다(storagePath null):
// 다시 올리면 version 이 이어서 올라가야 client 의 `.axlab/materials.json`(받은 버전)과 겹치지 않는다.
export const courseMaterials = sqliteTable('course_materials', {
  courseId: text('course_id')
    .primaryKey()
    .references(() => courses.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  // 데이터 폴더 기준 상대 경로(files/<courseId>/materials-<id>.tar.gz). null = 지금 자료 없음
  storagePath: text('storage_path'),
  sha256: text('sha256').notNull(),
  size: integer('size').notNull(),
  fileCount: integer('file_count').notNull(),
  uploadedBy: text('uploaded_by').notNull(),
  createdAt: integer('created_at').notNull(),
});

// 과정 관리 키 — provider 마다 하나. 암호문만(secrets.ts).
// openrouter: src/server/learner-keys.ts (AAD = courseId:openrouter:management), runpod: src/server/runpod/keys.ts (AAD = courseId:runpod:management)
export type KeyProvider = 'openrouter' | 'runpod';
export const courseKeys = sqliteTable(
  'course_keys',
  {
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<KeyProvider>().notNull().default('openrouter'),
    keyEnc: text('key_enc').notNull(),
    last4: text('last4').notNull(),
    savedAt: integer('saved_at').notNull(),
    // 키가 속한 계정 id(RunPod myself.id) — 켜진 파드가 있을 때 다른 계정 키로 바꾸지 못하게. OpenRouter 는 null
    accountId: text('account_id'),
  },
  (t) => [primaryKey({ columns: [t.courseId, t.provider] })],
);

// 과정 RunPod 설정(src/server/runpod/settings.ts). S3 비밀 키는 암호문(AAD = courseId:runpod:s3). started = 강사가 "실습 시작"을 눌렀음.
export const courseRunpod = sqliteTable('course_runpod', {
  courseId: text('course_id')
    .primaryKey()
    .references(() => courses.id, { onDelete: 'cascade' }),
  image: text('image').notNull(),
  gpuTypes: text('gpu_types', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
  cloudType: text('cloud_type').$type<RunpodCloud>().notNull().default('SECURE'),
  // GPU: 보안 클라우드에서 목록을 다 시도해도 재고가 없으면 같은 목록을 커뮤니티 클라우드로 한 번 더(cloudType 이 SECURE 일 때만 뜻이 있다)
  communityFallback: integer('community_fallback', { mode: 'boolean' }).notNull().default(false),
  diskGb: integer('disk_gb').notNull(),
  persistence: text('persistence').$type<RunpodPersistence>().notNull().default('none'),
  s3Endpoint: text('s3_endpoint'),
  s3Bucket: text('s3_bucket'),
  s3Region: text('s3_region'),
  s3AccessKeyId: text('s3_access_key_id'),
  s3SecretEnc: text('s3_secret_enc'),
  s3SecretLast4: text('s3_secret_last4'),
  s3Prefix: text('s3_prefix'),
  volumeDataCenterId: text('volume_data_center_id'),
  volumeSizeGb: integer('volume_size_gb'),
  idleMinutes: integer('idle_minutes').notNull(),
  budgetUsd: real('budget_usd').notNull(),
  maxPods: integer('max_pods').notNull(),
  maxHours: integer('max_hours').notNull(),
  selfStart: integer('self_start', { mode: 'boolean' }).notNull().default(false),
  started: integer('started', { mode: 'boolean' }).notNull().default(false),
  // 예약 실습 시간(src/server/runpod/schedule.ts) — 한 번(startAt·endAt KST) 또는 매주(days·start·end). scheduleActive = 지금 적용한 시간 칸 키(재시작 뒤 이어서)
  schedule: text('schedule', { mode: 'json' }).$type<RunpodScheduleEntry[]>().notNull().default(sql`'[]'`),
  scheduleActive: text('schedule_active'),
  // 파드 LMS_ORIGIN 으로 쓸 AXLAB 출처(사람 요청이 없는 예약 "모두 시작"용) — 강사가 모두 시작·예약 저장한 요청의 출처
  labOrigin: text('lab_origin'),
  updatedAt: integer('updated_at').notNull(),
});

// 교육생 파드 기록(src/server/runpod/pods.ts). podId = RunPod 파드 id(만드는 중이면 null). name = RunPod 파드 이름 axlab-<서버 id>-<id>(고아 탐지).
// status: creating · running · stopping(삭제 요청했지만 RunPod 가 아직 확인 안 함) · stopped · failed. 켜진 행 = stoppedAt 없음.
// 정지 = 파드 삭제 — 행은 남기고 stoppedAt 을 채운다(비용 누적 추정). 파드 비밀은 없다(사용자 결정 2026-11-02 — 토큰·비밀번호 없이 직접 연결).
export const runpodPods = sqliteTable(
  'runpod_pods',
  {
    id: id(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    podId: text('pod_id'),
    name: text('name').notNull(),
    status: text('status').notNull(),
    image: text('image').notNull(),
    gpuType: text('gpu_type'),
    // 실제로 만든 클라우드(GPU 재고 순회 결과 — SECURE/COMMUNITY)
    cloudType: text('cloud_type').$type<RunpodCloud>(),
    costPerHr: real('cost_per_hr').notNull().default(0),
    volumeId: text('volume_id'),
    startedAt: integer('started_at').notNull(),
    lastActivityAt: integer('last_activity_at').notNull(),
    // RunPod 에서 마지막으로 켜져 있는 것을 본 시각(배포·맞추기·활동 폴링) — "사라짐"으로 닫을 때 비용을 여기까지만 센다
    lastSeenAt: integer('last_seen_at'),
    stoppedAt: integer('stopped_at'),
    // 파드 웹 서버가 준비된 시각(10초 넘게 떨어진 두 번의 응답 — activity.ts). 없으면 준비 안 됨 — 정리기의 준비 감시가 본다
    readyAt: integer('ready_at'),
    // 끈 까닭(StopReason) — 학습 화면이 "준비되지 않았어요"를 알 수 있게
    stopReason: text('stop_reason'),
    // 0 = 처음 열기, 1 = 준비 감시가 다시 연 것(한 번만)
    attempt: integer('attempt').notNull().default(0),
    // 이 파드의 LMS_ORIGIN — 준비 감시가 다시 열 때 그대로
    labOrigin: text('lab_origin'),
  },
  (t) => [index('runpod_pods_course_user_idx').on(t.courseId, t.userId), index('runpod_pods_pod_idx').on(t.podId)],
);

// 교육생 네트워크 볼륨(보존 방식 volume) — 교육생마다 하나, 강사가 지우기 전까지 남는다.
export const runpodVolumes = sqliteTable(
  'runpod_volumes',
  {
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    volumeId: text('volume_id').notNull(),
    dataCenterId: text('data_center_id').notNull(),
    sizeGb: integer('size_gb').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.courseId, t.userId] })],
);

// RunPod 에 있는데 runpod_volumes 가 모르는 이 서버 이름(axlab-<서버 id>-vol-…)의 네트워크 볼륨 — 정리기 맞추기(runpod/volumes.ts)가 찾아 적는다.
// 저절로 지우지 않는다(교육생 작업이 있을 수 있다): 강사(과정을 아는 것)·서버 관리자(/admin)가 보고 지운다.
// courseId·userId = 이름으로 짐작한 과정·교육생(모르면 null). keyCourseId = 이 볼륨을 본 RunPod 키의 과정(지울 때 그 키로).
export const runpodOrphanVolumes = sqliteTable('runpod_orphan_volumes', {
  volumeId: text('volume_id').primaryKey(),
  name: text('name').notNull(),
  dataCenterId: text('data_center_id').notNull(),
  sizeGb: integer('size_gb').notNull(),
  courseId: text('course_id'),
  userId: text('user_id'),
  keyCourseId: text('key_course_id').notNull(),
  firstSeenAt: integer('first_seen_at').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
});

// RunPod 과정의 실습 환경 파일(강사가 올린 pyproject.toml·uv.lock, Task 2 runpod/pyproject.ts). 없으면 실습 패키지 프리셋으로 최소 pyproject 를 만든다.
// sha256 = pyproject + uv.lock 내용 지문(파드에 보내는 버전·S3 키·서명 주소 버전).
export const runpodPyproject = sqliteTable('runpod_pyproject', {
  courseId: text('course_id')
    .primaryKey()
    .references(() => courses.id, { onDelete: 'cascade' }),
  pyproject: text('pyproject').notNull(),
  uvLock: text('uv_lock'),
  sha256: text('sha256').notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

// 학습자별 OpenRouter 키. 암호문만(AAD = courseId:learner:userId) — hash 는 OpenRouter 쪽 키 식별자(조회·회수용, 비밀 아님).
// state: active | revoked (회수한 뒤 다시 발급하면 같은 칸을 새 키로 바꾼다)
export const learnerKeys = sqliteTable(
  'learner_keys',
  {
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    keyEnc: text('key_enc').notNull(),
    hash: text('hash').notNull(),
    last4: text('last4').notNull(),
    limitUsd: real('limit_usd').notNull(),
    // revoke_pending: 과정에서 빠져 회수를 시도했지만 OpenRouter 가 받지 않음 — 키 목록에 '회수 대기'로 남아 다시 회수할 수 있다(.env 로는 안 나감)
    state: text('state').$type<'active' | 'revoked' | 'revoke_pending'>().notNull().default('active'),
    issuedAt: integer('issued_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.courseId, t.userId] })],
);

export const courseMembers = sqliteTable(
  'course_members',
  {
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    role: text('role').$type<MemberRole>().notNull(),
    perms: text('perms', { mode: 'json' }).$type<MemberPerms>(),
  },
  (t) => [primaryKey({ columns: [t.courseId, t.userId] }), index('course_members_user_idx').on(t.userId)],
);

// 컬럼 이름은 src/lib/course/types.ts 의 Quiz 필드와 같다.
export const quizzes = sqliteTable('quizzes', {
  id: id(),
  courseId: text('course_id')
    .notNull()
    .references(() => courses.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  desc: text('desc').notNull().default(''),
  start: text('start').notNull(),
  end: text('end').notNull(),
  limit: integer('limit').notNull().default(0),
  attempts: integer('attempts').notNull().default(1),
  reveal: text('reveal').$type<Reveal>().notNull().default('after'),
  showAnswers: integer('show_answers', { mode: 'boolean' }).notNull().default(true),
  pass: integer('pass').notNull().default(0),
  shuffleQ: integer('shuffle_q', { mode: 'boolean' }).notNull().default(false),
  shuffleO: integer('shuffle_o', { mode: 'boolean' }).notNull().default(false),
  visible: integer('visible', { mode: 'boolean' }).notNull().default(false),
  createdAt: createdAt(),
});

// Question(mc | sa) 한 행. mc 면 options + answer(인덱스), sa 면 answer(문자열). answer 는 json.
export const quizQuestions = sqliteTable(
  'quiz_questions',
  {
    id: id(),
    quizId: text('quiz_id')
      .notNull()
      .references(() => quizzes.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    type: text('type').$type<'mc' | 'sa'>().notNull(),
    prompt: text('prompt').notNull(),
    options: text('options', { mode: 'json' }).$type<string[]>(),
    answer: text('answer', { mode: 'json' }).$type<number | string>().notNull(),
    explain: text('explain'),
    code: text('code'),
    image: text('image'),
    imageAlt: text('image_alt'),
  },
  (t) => [index('quiz_questions_quiz_idx').on(t.quizId, t.position)],
);

export const quizAttempts = sqliteTable(
  'quiz_attempts',
  {
    id: id(),
    quizId: text('quiz_id')
      .notNull()
      .references(() => quizzes.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    answers: text('answers', { mode: 'json' }).$type<Record<string, number | string | undefined>>().notNull(),
    score: integer('score').notNull().default(0),
    startedAt: integer('started_at').notNull(),
    submittedAt: integer('submitted_at'),
    // 마감(제한 시간·응시 기간 종료)이 지나 서버가 마지막 임시 저장 답으로 강제 제출했다(src/server/quizzes.ts)
    forced: integer('forced', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('quiz_attempts_quiz_user_idx').on(t.quizId, t.userId), index('quiz_attempts_open_idx').on(t.submittedAt)],
);

export const files = sqliteTable(
  'files',
  {
    id: id(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    folder: text('folder'),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    size: integer('size').notNull(),
    storagePath: text('storage_path').notNull(),
    ownerId: text('owner_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('files_course_idx').on(t.courseId)],
);

export const channels = sqliteTable(
  'channels',
  {
    id: id(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    desc: text('desc').notNull().default(''),
    posting: text('posting').$type<'all' | 'staff'>().notNull().default('all'),
    kind: text('kind').$type<'channel' | 'dm'>().notNull().default('channel'),
  },
  (t) => [index('channels_course_idx').on(t.courseId)],
);

// DM 참여자
export const channelMembers = sqliteTable(
  'channel_members',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] })],
);

export const messages = sqliteTable(
  'messages',
  {
    id: id(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    authorId: text('author_id').notNull(),
    parentId: text('parent_id'),
    text: text('text').notNull(),
    fileId: text('file_id'),
    createdAt: createdAt(),
  },
  (t) => [index('messages_channel_idx').on(t.channelId, t.createdAt)],
);

export const reactions = sqliteTable(
  'reactions',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    emoji: text('emoji').notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
);

// ── Better Auth 테이블 (better-auth 1.7, usePlural) ─────────────────────────────
// 코어(user·session·account·verification) + 플러그인 필드: username(username·displayUsername),
// anonymous(isAnonymous), admin(role·banned·banReason·banExpires, session.impersonatedBy).
// accountKind: 가입 경로로 서버가 정한다(src/server/auth.ts) — 'instructor'(이메일 가입) | 'learner'(그 외).
export type AccountKind = 'instructor' | 'learner';

const ts = (name: string) => integer(name, { mode: 'timestamp_ms' });

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  username: text('username').unique(),
  displayUsername: text('display_username'),
  isAnonymous: integer('is_anonymous', { mode: 'boolean' }).default(false),
  role: text('role'),
  banned: integer('banned', { mode: 'boolean' }).default(false),
  banReason: text('ban_reason'),
  banExpires: ts('ban_expires'),
  accountKind: text('account_kind').$type<AccountKind>().notNull().default('learner'),
  // 강사가 명단에서 만든 계정이면 만든 과정(소유 과정). 그 과정의 강사(·교육생 관리 보조강사)만 비밀번호를 초기화하고,
  // 그 과정의 강사만 이 아이디를 자기 다른 과정에 붙일 수 있다(src/server/roster.ts). 서버만 쓴다.
  createdByCourseId: text('created_by_course_id'),
  // 가입 동의(src/server/consent.ts) — 스스로 만든 계정(첫 설정·강사 가입·외부 로그인 첫 로그인)이고 axlab.yaml 에 약관·개인정보 주소나
  // 최소 나이가 있었을 때만. 동의 시각과 그때의 주소·판·최소 나이. 강사가 만든 명단 계정·PIN 익명은 null. 서버만 쓴다.
  consentAt: ts('consent_at'),
  consentTermsUrl: text('consent_terms_url'),
  consentPrivacyUrl: text('consent_privacy_url'),
  consentMinAge: integer('consent_min_age'),
  consentVersion: text('consent_version'),
  // 서버 관리자 — 첫 설정으로 만든 강사(마이그레이션이 기존 가장 이른 강사에 표시). 서버 전체 감사 기록(/admin/audit)을 본다. 서버만 쓴다.
  isOwner: integer('is_owner', { mode: 'boolean' }).notNull().default(false),
});

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    expiresAt: ts('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    impersonatedBy: text('impersonated_by'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: ts('access_token_expires_at'),
    refreshTokenExpiresAt: ts('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('accounts_user_idx').on(t.userId)],
);

export const verifications = sqliteTable(
  'verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('verifications_identifier_idx').on(t.identifier)],
);

// ── 자리(device) ───────────────────────────────────────────────────────────────
// 교육생 PC 의 client 하나 = 자리 하나(익명). 사람은 로그인해 페어링한 동안만 그 자리에 앉는다(device_seats) — src/server/devices.ts.
// id 는 공개 식별자이자 labId([a-z0-9]{20}) — 실습 주소·쿠키 경로·허브 키에 쓴다. 토큰·페어 코드는 SHA-256 해시만 둔다.
export type DeviceIde = 'jupyter' | 'code-server' | 'vscode';

export const devices = sqliteTable(
  'devices',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    hostname: text('hostname').notNull().default(''),
    os: text('os').notNull().default(''),
    ide: text('ide').$type<DeviceIde>().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    pairCodeHash: text('pair_code_hash').unique(),
    pairCodeExpiresAt: integer('pair_code_expires_at'),
    // 처음 페어링한 시각 — 한 번도 페어링하지 않은 자리는 24시간 뒤 지운다
    pairedAt: integer('paired_at'),
    // 등록한 IP(알 때만) — IP 당 페어링 안 된 자리 수 제한
    registeredIp: text('registered_ip'),
    createdAt: createdAt(),
    lastSeenAt: integer('last_seen_at'),
    revokedAt: integer('revoked_at'),
  },
  (t) => [index('devices_unpaired_idx').on(t.pairedAt, t.createdAt), index('devices_unpaired_ip_idx').on(t.registeredIp, t.pairedAt)],
);

// 착석: 열린 착석(ended_at IS NULL)은 자리마다 하나, 사람마다 하나(한 사람 한 자리).
export const deviceSeats = sqliteTable(
  'device_seats',
  {
    id: id(),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    startedAt: integer('started_at').notNull(),
    endedAt: integer('ended_at'),
  },
  (t) => [
    uniqueIndex('device_seats_open_device_uq').on(t.deviceId).where(sql`ended_at IS NULL`),
    uniqueIndex('device_seats_open_user_uq').on(t.userId).where(sql`ended_at IS NULL`),
    index('device_seats_course_idx').on(t.courseId, t.endedAt),
  ],
);

// LAN 실습 포트 장부: 포트(= 실습 출처 http://<IP>:<포트>)마다 마지막으로 쓴 자리. 브라우저의 출처별 상태(실습 쿠키 12시간·서비스 워커·
// localStorage)가 남아 있을 동안은 그 포트를 다른 자리에 주지 않는다(src/server/lan-ports.ts). 자리를 지워도 남긴다(FK 없음) — 쿠키는 남으므로.
export const labPorts = sqliteTable(
  'lab_ports',
  {
    port: integer('port').primaryKey(),
    labId: text('lab_id').notNull(),
    claimedAt: integer('claimed_at').notNull(),
    // 놓은 시각 — null 이면 지금 쓰는 중(서버가 꺼졌다 켜지면 켤 때 놓은 것으로 본다)
    releasedAt: integer('released_at'),
  },
  (t) => [index('lab_ports_lab_idx').on(t.labId)],
);

export type AuditActorKind = 'instructor' | 'assistant' | 'learner' | 'anonymous' | 'system';

// 감사 기록(쓰기 전용 — src/server/audit.ts 만 쓰고, 지우는 건 보관 기간 지난 것뿐). courseId 가 없으면 서버 전체 일(로그인·첫 설정·강사 가입).
export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: id(),
    at: integer('at').notNull(),
    actorUserId: text('actor_user_id'),
    actorLabel: text('actor_label').notNull(),
    actorKind: text('actor_kind').$type<AuditActorKind>().notNull(),
    ip: text('ip'),
    courseId: text('course_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    summary: text('summary').notNull(),
    meta: text('meta'),
  },
  (t) => [
    index('audit_events_course_at_idx').on(t.courseId, t.at),
    index('audit_events_at_idx').on(t.at),
    // 교육생의 "내 실습 칸을 연 기록"(action = lab.staff_open, targetId = 자리 주인)
    index('audit_events_action_target_idx').on(t.action, t.targetId, t.at),
  ],
);

// 교안 판서(src/server/ink.ts). ownerId null = 강사 공유 판서, 값이 있으면 그 사람의 개인 필기(본인만 조회).
// deckFileId = 획을 그린 때의 교안 파일 id — 교안을 바꾸면 id 가 달라져 이전 판서는 보이지 않는다(지우지는 않는다).
export const annotations = sqliteTable(
  'annotations',
  {
    id: id(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    deckFileId: text('deck_file_id').notNull(),
    page: integer('page').notNull(),
    strokeId: text('stroke_id').notNull(),
    ownerId: text('owner_id'),
    // 유일 키용: 공유 = '', 개인 = ownerId (NULL 은 유일 인덱스에서 서로 다른 값이라 따로 둔다)
    ownerKey: text('owner_key').notNull().default(''),
    data: text('data', { mode: 'json' }).notNull().$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('annotations_stroke_uq').on(t.courseId, t.deckFileId, t.page, t.ownerKey, t.strokeId)],
);
