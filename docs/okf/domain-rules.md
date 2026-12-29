---
type: Reference
title: 도메인 규칙 — 과정·퀴즈·자료·소통
description: OSS 1단계에서 서버가 강제하는 과정·PIN·퀴즈 응시/채점·자료 공개·소통 규칙
tags: [axlab, quiz, files, chat, course]
timestamp: 2026-11-01
---

# 과정

- 과정은 강사 계정만 만든다. 만들 때 기본 채널 3개: `공지사항`(staff 전용), `질문-답변`, `자유`.
- PIN 은 6자리 숫자, 서버 전체에서 유일. 입장 비밀번호(4자리, 해시 저장)가 없으면 PIN 을 저장할 수 없다(400). 입장 비밀번호는 다시 내려주지 않는다.
- 과정 기능 on/off(교안·실습·평가·자료·소통 — AI 튜터는 v1 범위 밖이라 없고, 옛 기능 JSON 의 `tutor` 키는 읽을 때 버린다)는 화면과 **서버가 함께 지킨다**(`src/server/features.ts` `requireFeature*` — 꺼진 기능은 학습자만 403 `Feature is turned off`, 강사·보조강사는 준비할 수 있음): 교안·판서(`deck.ts`·`ink.ts` — HTTP·소켓 `ink:*`·실시간 방 입장), 평가(`quizzes.ts`·응시 라우트), 자료(`files.ts`), 소통(`chat.ts`), 실습 준비물(`course-frame.ts` — 실습이 꺼지면 course 프레임의 practice·materials 가 null, `materials.ts`), SSR 탭(`courses/[courseId]/[tab]/page.tsx`).
- 명단에서 빼면(`roster.removeMember` — 명단 계정·익명 입장자 공통) 학습자 OpenRouter 키를 자동 회수: 먼저 `learner_keys.state='revoke_pending'`(그 순간부터 .env 로 안 나감) → OpenRouter 끄기 성공이면 `revoked`, 실패(관리 키 없음·오류)면 회수 대기로 남아 키 목록 끝에 '명단에서 빠짐 · 다시 회수'. 회수 대기 중 같은 사람 재발급은 거절(옛 키 hash 를 덮지 않게). 감사 `keys.learner_revoke` meta `{reason:'removed', pending}`.
- 실습 설정(`src/server/practice.ts`): IDE(jupyter|vscode — 바꾸는 길은 과정 PATCH `ide` 하나, 바뀌면 감사 `course.practice_saved` meta `{ide}` + `notifyCourseChanged`; `savePractice` 는 ide 를 받지 않음)·패키지 묶음(`base` 커널만 · `data` · `ml` · `web` · `none` 설치 안 함, 기본 `base`)·직접 추가 줄. 묶음 고정 버전은 `src/lib/course/practice.ts`(plan Global Constraints). 최종 설치 목록 `resolvePackages` = `ipykernel==7.4.0` + 묶음 + 직접 추가(같은 패키지 이름이면 직접 추가가 묶음 것을 대신 — ipykernel 은 빼고, 직접 추가의 ipykernel 은 400; `none` 은 빈 목록). 저장은 강사만(보조강사는 읽기만 — `getPracticeFor`), 감사 `course.practice_saved`(바뀐 칸 이름).
- 과정 환경 변수(`src/server/course-env.ts`): 저장 = 목록 전체로 바꾸기(없는 이름은 지움), `{ name, keep: true }` 는 저장된 값 그대로(가려진 채 저장해도 지워지지 않게). 환경 변수·실습 설정을 저장하면 `notifyCourseChanged`(`course-frame.ts` — 착석 자리에 course 프레임, Task 7 이 채움).
- OpenRouter 키(`src/server/learner-keys.ts`·`openrouter.ts`): 관리 키는 과정마다 하나, OpenRouter `GET /keys` 로 확인한 뒤에만 암호화 저장(`course_keys`, 화면엔 마지막 4자리). 학습자 키는 `axlab-<과정 id 해시 8>-<사람 id 해시 8>` 이름(이름 비공개)·1인 한도로 발급(`learner_keys` 암호문), 회수는 PATCH disabled → 실패 시 DELETE → 둘 다 안 되면 502 로 그대로 둠. 저장·발급·회수는 강사만, 목록(사용량 30초 캐시)은 강사·보조강사. 응답·로그·감사에 키 없음. `courses.openai_compat` 을 켜면 학습자 .env 에 `OPENAI_API_KEY`·`OPENAI_BASE_URL` 도 들어가고, 이미 저장된 `OPENAI_*` 환경 변수가 있으면 켜기를 거부(이름 안내). 테스트는 `AXLAB_OPENROUTER_API` 로 가짜 서버. 감사: `keys.admin_save`·`keys.admin_delete`·`keys.learner_issue`·`keys.learner_revoke`(환경 변수 값 보기는 `course.env_revealed`, 이름만). RunPod 관리 키 칸은 OSS 에서 없앰.
- 실습 자료(`src/server/materials.ts`, spec F4): 강사가 파일 여러 개 또는 `.zip` 하나를 올리면 서버가 실제 `materials.tar.gz` 하나로 묶는다(zip 은 `safe-zip.ts` 규칙으로 임시 폴더에 풀어 다시 묶음 — 풀린 1GB·파일 5,000(폴더 항목 빼고) 상한, 여러 파일은 경로 뺀 이름·같은 이름 거부. 교육생 PC 어느 OS 에서도 풀리게 Windows 금지 이름(`<>:"\|?*`·제어 문자·CON/PRN/AUX/NUL/COM1–9/LPT1–9(확장자 무관)·끝의 점/공백)과 대소문자·NFC 만 다른 두 경로(폴더 포함)는 두 이름을 적은 한국어 문구로 거부, 묶음 안 경로는 NFC. 올린 바이트·zip 머리글 합계가 남은 과정 공간보다 크면 풀지 않음). tar 는 의존성 없는 `tar.ts`(ustar + 100바이트 넘거나 ASCII 아닌 경로는 PAX path, 파일만·0644·mtime = 올린 시각·경로 정렬) → gzip. `course_materials`(0014)는 과정마다 한 행·최신 하나만(이전 tar.gz 지움), 지워도 행은 남겨 version 을 잇는다(client 가 받은 버전과 겹치지 않게). tar.gz 크기는 과정 저장 공간 한도에 센다(바꿀 때는 이전 묶음 빼고). 올리기·지우기는 강사만, 정보·내려받기(`GET /api/courses/<id>/materials[?download=1]`)는 강사·보조강사, client 는 `GET /api/seat/materials`(device 토큰 Bearer — 터널과 같은 토큰, 착석 없음·`?course=` 가 착석 과정과 다르면 403, 머리글 `x-axlab-materials-version`·`x-axlab-materials-sha256`; 과정 실습 기능이 꺼져 있으면 404). 지우기는 `?version=` 을 주면 그 사이 새 버전일 때 409(조건부 UPDATE). 내려받기는 파일을 먼저 열고(바꾸는 중에도 이전 버전 끝까지), 행을 읽은 뒤 파일이 지워졌으면 한 번 다시. 서버 시작 때 `sweepMaterials`(남은 `tmp/materials-*`·DB 가 가리키지 않는 `materials-*.tar.gz`). 새 버전·지우기 뒤 `notifyCourseChanged`. 감사 `materials.upload`(version·size·fileCount·from)·`materials.delete`.

# 퀴즈

- 공개 조건 `reveal`: `instant`(제출 직후) / `after`(응시 기간 종료 후) / `never`. 조건 전에는 정답·해설·정오가 학습자에게 가지 않는다.
- 응시 횟수 `attempts`(0 = 무제한), 기간·비공개 위반은 409.
- **마감 = min(시작 + 제한 시간, 응시 종료 시각)**, 제한 시간 0 이면 종료 시각만.
- 응시 중 답은 서버에 임시 저장(변경 1초 뒤·문제 이동 시). 마감 + 30초가 지나면 서버가 마지막 임시 답으로 **강제 제출·채점**(`forced`), 브라우저가 꺼져 있어도 30초 주기 sweep 이 처리.
- 마감 뒤 들어온 제출은 새 답을 무시하고 강제 제출 결과를 돌려준다. 같은 제출을 다시 보내면 저장된 결과(200).
- 강사의 "미리 풀어보기"는 브라우저 안에서만(응시 기록 없음).
- 시각은 모두 KST 벽시계 문자열(`YYYY-MM-DDTHH:mm`)로 저장하고 `src/lib/time.ts` 로 +09:00 해석.

# 자료·교안

- 폴더: `slides`·`data`·`submit`·`ref`. 학습자는 `submit` 에만 올릴 수 있고, `submit` 에서는 자기 파일만 본다. 강사진은 모두 본다.
- 교안 PDF 는 과정당 1개(`courses.slideFileId`), 새로 올리면 이전 파일 삭제. HTML 교안은 후속 보강.
- 파일을 지우면 그 파일을 가리키는 메시지의 첨부는 비운다.

# 소통

- `공지사항`(staff 전용) 은 강사·`notice` 보조강사만 작성.
- DM: 강사진 ↔ 누구나, 학습자 → 강사진만(학습자끼리 DM 없음).
- 메시지 4,000자, 공백 제거, 파일만 첨부하면 빈 글 허용. 사용자 당 10초 10개.
- 메시지 본문은 원문 저장, 화면은 간단 마크다운 렌더(HTML 주입 없음).
- 과정에서 내보내면 즉시 모든 방에서 빠지고 화면은 과정 목록으로.

# Citations

1. `src/server/courses.ts`, `quizzes.ts`, `files.ts`, `chat.ts`
