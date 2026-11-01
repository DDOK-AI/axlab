import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { Features, Ide, Reveal } from '@/lib/course/types';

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
  createdAt: createdAt(),
});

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

// ── Better Auth 테이블 (better-auth 1.7.14, usePlural) ─────────────────────────────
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
