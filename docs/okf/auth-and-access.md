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

# Citations

1. `src/server/auth.ts`, `src/server/consent.ts`, `src/server/roster.ts`, `src/server/courses.ts`
