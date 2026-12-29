---
type: Reference
title: 인증과 접근 제어
description: 계정 종류, 로그인 방식, 과정 역할·권한, 계정 소유 규칙, 외부 로그인 제약
tags: [axlab, auth, better-auth, roles, permissions]
timestamp: 2026-11-01
---

# 계정 종류 (`users.accountKind`, 서버만 설정)

| 종류 | 만드는 방법 | 로그인 |
|---|---|---|
| instructor | 첫 실행 설정 / `AXLAB_ALLOW_SIGNUP=true` 일 때 이메일 가입 | 이메일 + 비밀번호 |
| learner | 강사가 명단에 등록(초기 비밀번호 강사 지정, 6자 이상) / 외부 로그인으로 처음 들어온 사용자 | 아이디(실명 또는 이메일) + 비밀번호 / 외부 로그인 |
| 익명 | PIN + 입장 비밀번호(4자리) + 닉네임 | 과정 하나에만 소속 |

- 아이디(username)는 서버에서만 정하고 바꿀 수 없다. 클라이언트가 `username`/`displayUsername` 을 보내면 400.
- 표시 이름: 익명은 자기 닉네임만 바꿀 수 있다. 강사 이름 변경은 후속 보강 항목.

# 가입 동의 (`src/server/consent.ts`)

`axlab.yaml` 의 `legal.terms_url`·`privacy_url`·`min_age` 중 하나라도 있으면, **스스로 계정을 만드는 경로**는 동의가 빠진 요청으로 계정을 만들지 않는다(서버 강제). 만든 계정에는 `users.consent_at`(시각)·`consent_terms_url`·`consent_privacy_url`·`consent_min_age`·`consent_version`(그때의 설정)을 남긴다(마이그레이션 0009). 요청 본문으로는 이 칸들을 넣을 수 없다(Better Auth `input: false` → 400).

| 경로 | 동의 |
|---|---|
| 첫 설정 `/setup` | 본문 `consent: {terms, privacy, age}`(값은 정확히 `true`) — 빠지면 400 `Consent required`(설정 코드 확인 뒤, 시도 제한에 세지 않음) |
| 강사 이메일 가입(`AXLAB_ALLOW_SIGNUP`) | 같은 `consent` — 빠지면 400 `code: CONSENT_REQUIRED` |
| 외부 로그인 **첫** 로그인(새 계정) | 로그인 화면이 시작 전에 `POST /api/consent` → 서명한 쿠키 `axlab_consent`(10분, httpOnly, SameSite=Lax, 서버 비밀에서 뽑은 키). 콜백이 새 계정을 만들 때만 확인 — 없거나 만료·설정이 바뀌었으면 계정을 만들지 않고 `/login?error=consent_required`. 이미 있는 계정의 로그인은 그대로 |
| 강사가 만든 명단 계정(`/admin/create-user`) | 없음 — **강사(운영자) 책임**. 수강생 고지·동의(만 14세 미만이면 법정대리인 동의 포함)는 수업 전에 강사·운영자가 받는다 |
| PIN 익명 입장 | 없음 — 강사 과정에 닉네임으로만 참여(계정·이메일 없음). 위와 같이 강사 책임 |

- 나이 확인은 자기 신고다(신분 확인 아님). OSS 는 `min_age` 로 운영자가 정한다(기본 없음) — 스스로 계정을 만드는 화면에만 적용되고, 명단 계정·PIN 입장 수강생의 동의(만 14세 미만이면 법정대리인 동의)는 운영자 책임이다.
- 외부 로그인 콜백이 `form_post`(크로스 사이트 POST)인 공급자는 SameSite=Lax 쿠키가 실리지 않아 첫 로그인이 늘 `consent_required` 로 끝난다(Google·카카오·네이버·일반 OIDC 기본 설정은 GET 콜백으로 **추정** — 실제 공급자로는 미검증).

# 과정 역할과 권한

`course_members.role` = instructor / assistant / learner. 보조강사는 `perms` 로 세분:

| perm | 허용 |
|---|---|
| quiz | 퀴즈 관리, 정답·응시 현황 보기 |
| files | 교안·자료 올리기·지우기 |
| students | 수강생 명단 관리·비밀번호 초기화 |
| notice | 공지(staff 전용 채널) 작성 |

- 과정 설정 저장·보조강사 추가/삭제는 강사만.
- 교안 판서: 공유 판서 쓰기·지우기는 강사와 `files` 또는 `notice` 보조강사만, 개인 필기는 본인만 조회(강사 포함 남은 못 봄). 학습자는 `slides` 기능이 꺼지면 403. 판서는 교안 파일 id 에 묶여 교안을 바꾸거나 지우면 함께 지워지고(`files.ts deleteFile`), 과정에서 빠진 사람의 개인 필기도 지워진다(`ink.ts removeUserInk`). 다시보기(`GET …/ink/replay`)는 공유 판서만.
- 권한 판단은 HTTP 라우트·소켓 이벤트·페이지 초기 데이터가 **같은 함수**를 쓴다.

# 계정 소유 (다른 강사 수강생 가로채기 방지)

- 명단으로 만든 계정은 `createdByCourseId` 로 소유 과정이 기록된다.
- 이미 있는 아이디를 내 과정에 붙이는 것은 그 계정 소유 과정의 강사일 때만(아니면 409 "이미 다른 과정에서 쓰는 아이디예요"). 비밀번호 초기화도 소유 과정의 강사·`students` 보조강사만.
- 외부 로그인으로만 만들어진 계정(소유 과정 없음, 비밀번호 없음, 이메일 인증됨)은 이메일로 명단·보조강사에 붙일 수 있다. 이메일 미인증이면 거부.
- 외부 로그인은 같은 이메일의 기존 계정에 **자동 연결하지 않는다**(명단 이메일은 강사가 입력한 미인증 값).

# 외부 로그인 제약

Google·카카오·네이버 등은 사설 IP(`http://192.168.x.x`)를 콜백으로 등록할 수 없다 → 외부 로그인은 공개 도메인이 있는 설치에서만. 교육장 사설 IP 설치에서 외부 계정 로그인을 중개하는 기능은 OSS 범위 밖이다(같은 내부망의 사내 IdP 는 가능). 설정 형식은 `docs/oss-external-login.md`.

# 세션

Better Auth 세션 쿠키(httpOnly, `AXLAB_PUBLIC_URL` 이 https 일 때만 Secure). 로그아웃은 signOut 후 전체 새로고침(공용 PC 교대 시 상태가 남지 않게). 비밀번호 초기화는 세션 삭제 + 열린 소켓 끊기. 로그아웃·비밀번호 초기화는 그 사람의 자리 착석도 끝낸다(`src/server/devices.ts`). LMS 화면은 다른 출처의 틀(iframe)에 들어가지 않는다(`frame-ancestors 'self'`, `/login`·`/pair` 는 `'none'`).

# 자리 페어링·실습 열기

교육생 PC client 가 연 `/pair?code=…` 는 로그인 전이면 `/login?next=` 로 보낸다(PIN 입장·계정·외부 로그인 모두 돌아옴, `next` 는 같은 출처 상대 경로만). 로그인 뒤 소속 과정을 고르고(하나면 미리 선택) 버튼으로 앉는다(이미 다른 자리에 앉아 있으면 '여기로 옮겨요' 안내 — 어느 자리인지는 안 보임). 실습 열기 권한 `canOpenLab(user, labId)`: 지금 앉은 사람 'owner', 그 착석 과정의 instructor·assistant 'staff'(보기·편집), 그 밖 null. staff 가 교육생 PC 에서 그 사람 OS 계정 권한으로 코드·터미널을 돌릴 수 있으므로 착석 고지(`SEAT_REMOTE_ACCESS_NOTICE` — 페어 화면 앉기 버튼 위·`/join` 스크립트·Python client 페어 주소 안내, 골든 픽스처 `formats.remoteAccessNotice` 로 묶음)를 보여 준다.

# 감사 기록 (`src/server/audit.ts`)

누가·언제·무엇을 — `audit_events`, 쓰기 전용(고치기·지우기 API 없음, `audit.retention_days`(기본 365) 지난 것만 서버가 지움). 비밀값은 남기지 않는다(summary·meta·이름은 `redact` 를 지나고, 과정 설정은 **바뀐 칸 이름만**). 식별자(targetId, meta 의 courseId·userId·actorId·targetId)는 `redactId` — 분명한 토큰 모양(sk-·glpat-·Bearer·64자 hex)만 가리고 짧은 설정 코드 모양은 건너뛴다(UUID 조각이 걸려 기록이 망가지지 않게). 설정 코드 모양 자체도 더 긴 하이픈·영숫자 토큰 안에서는 맞추지 않는다.

| 어디서 | 동작 | 남기는 곳 |
|---|---|---|
| 첫 설정 | `setup.first` | `setup.ts runSetup` |
| 계정 로그인 성공·실패(이메일·아이디), 외부 로그인 콜백 성공 | `auth.login`·`auth.login_failed` — 실패는 **입력값을 남기지 않는다**: 아이디가 있는 계정이면(Better Auth 처럼 소문자·trim) 그 계정 이름·targetId, 없으면 '알 수 없는 사용자'(`meta.known`) | Better Auth `hooks.after`(성공 = 새 세션) → `auth-audit.ts` |
| PIN 입장 성공·실패 | `auth.pin_join`(익명·닉네임, 과정 범위)·`auth.pin_failed`(입력한 PIN·비밀번호 없음, 있는 PIN 이면 그 과정·없는 PIN 이면 서버 범위, IP 하나당 1분에 한 줄) | `courses.ts joinByPin` |
| 로그아웃 · 본인 비밀번호 바꾸기 | `auth.logout`·`auth.password_change` | `hooks.before /sign-out`·`hooks.after /change-password` |
| 강사 이메일 가입 · 외부 로그인 첫 로그인(새 계정) | `auth.instructor_signup`·`auth.external_first_login` | `databaseHooks.user.create.after` |
| 과정 만들기·설정·PIN·입장 비밀번호 | `course.*` | `courses.ts createCourse·updateCourse` |
| 명단 추가(교육생·보조강사)·빼기·비밀번호 초기화 | `roster.add`·`roster.remove`·`auth.password_reset`(과정 범위) | `roster.ts` |
| 자료·교안 올리기·지우기 | `files.*`·`slides.*` | `files.ts`(교안 바꾸기의 이전 파일 지우기는 따로 안 남김) |
| 퀴즈 공개·공개 해제 | `quiz.publish`·`quiz.close` | `quizzes.ts upsertQuiz`(visible 이 바뀔 때) |
| 자리 앉기·강사 폐기 | `seat.sit`·`seat.discard` | `devices.ts pairSeat·revokeSeatAsStaff` |
| 강사·보조강사가 교육생 실습 칸을 연 일 | `lab.staff_open`(targetId = 앉은 교육생) | 티켓 발급 `POST /api/labs/<labId>/ticket` → `seat-access.ts recordStaffLabOpen`, 같은 (사람, 자리, 앉은 사람) 10분에 한 번(메모리) |

- 상태를 바꾸는 도메인 함수는 마지막 인자로 `by: AuditBy`(`{ actor: Viewer, ip }` — 라우트가 `auditBy(viewer, req.headers)`)를 받는다. 없으면 기록하지 않는다(서버 안 호출).
- 보기: 과정 설정 "감사 기록"(`GET /api/courses/<id>/audit`, CSV `audit.csv` — 그 과정 강사만), 서버 범위 `/admin/audit`·`GET /api/admin/audit`(서버 관리자 `users.isOwner` 만, 그 밖 404), 교육생 `GET /api/me/lab-opens`(내 자리에 대한 `lab.staff_open` 만 — 누가·언제).
- PIN 익명 로그인 자체(`/sign-in/anonymous`)는 남기지 않는다(과정 입장이 위 `auth.pin_*` 로 남는다). 아직 기능이 없는 동작(보조강사 권한 변경 `roster.assistant_perms`·채팅 관리자 삭제 `chat.delete`)은 예약 이름 — 그 기능을 만들 때 연결한다.
- 과정 설정 "감사 기록" 탭은 그 과정 강사에게만 보인다(보조강사는 숨김). CSV 는 20,000줄까지 — 넘으면 마지막 줄 안내 + `x-axlab-truncated: 1`.
- 강사 실습 칸 열기 기록의 한계(12시간 실습 쿠키로 다시 열면 다시 남지 않음)는 `security-controls.md` 실습 출처 절.

# Citations

1. `src/server/auth.ts`, `src/server/consent.ts`, `src/server/roster.ts`, `src/server/courses.ts`, `src/server/audit.ts`
