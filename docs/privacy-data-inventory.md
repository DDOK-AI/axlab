# 개인정보 항목 목록 (AXLAB OSS)

AXLAB OSS 서버가 저장하는 개인정보를 테이블·칸 단위로 정리한 운영자용 자료다. 정본은 `src/server/db/schema.ts`(드리즐 스키마)와 데이터 폴더 구성(`docs/okf/architecture.md` "데이터")이며, 스키마가 바뀌면 이 문서도 같은 브랜치에서 고친다. 개인정보 처리방침을 쓸 때는 `docs/privacy-notice-template.md` 를 함께 본다.

- **처리 주체**: OSS 를 설치해 운영하는 사람·기관(운영자)이다. 주식회사 똑똑한청년들은 OSS 설치본의 데이터를 받거나 보지 않는다. OSS 는 텔레메트리를 보내지 않으며 Better Auth 텔레메트리도 꺼 두었다. 외부로 나가는 것은 운영자가 켠 기능(외부 로그인 공급자, OpenRouter 키 발급, RunPod 실습과 그 S3 보존)뿐이다.
- **위치**: 모두 `AXLAB_DATA_DIR`(기본 `./data`, 설치 패키지는 `~/axlab-data`) 한 폴더 안에 있다. `axlab.db`(SQLite), `files/`, `logs/`, `secret`, `setup-code`, `axlab.yaml`. 예외는 교육생 PC 의 client 파일(맨 아래 표)과, 운영자가 OpenRouter 관리 키를 넣었을 때 OpenRouter 로 보내는 값, RunPod 실습 과정에서 RunPod 파드·네트워크 볼륨과 S3 저장소에 생기는 것(아래 "RunPod 실습"·"외부로 보내는 것").
- **보관**: OSS 에는 **자동 삭제 기능이 없다**. 아래 표에 "자동"이라 적은 것만 서버가 스스로 지운다. 나머지는 운영자가 직접 지워야 한다(데이터 폴더 삭제, 또는 서버를 멈추고 `sqlite3 axlab.db` 로 해당 행 삭제). 운영자는 자기 보관 기간을 정해 처리방침에 적고 지켜야 한다.
- **볼 수 있는 사람**: "강사"는 그 과정의 instructor, "보조"는 권한이 있는 assistant 다(`docs/okf/auth-and-access.md`). 서버 PC 관리자(데이터 폴더를 읽을 수 있는 OS 사용자)는 언제나 전부 볼 수 있다.

## 계정 (Better Auth)

| 테이블.칸 | 무엇 | 목적 | 보관 | 볼 수 있는 사람 |
|---|---|---|---|---|
| `users.name` | 이름(강사·명단 수강생은 강사가 입력한 실명일 수 있음, PIN 입장은 닉네임) | 화면 표시·명단 | 수동 삭제 전까지 | 본인, 같은 과정 참여자(채팅·명단), 강사 |
| `users.email` | 이메일. 아이디가 실명인 명단 계정은 `learner-<무작위>@axlab.invalid` 자리표시 | 로그인 아이디·외부 로그인 연결 | 수동 | 본인, 강사(명단), 서버 관리자 |
| `users.username`·`display_username` | 명단 계정 아이디(실명 가능) | 로그인 | 수동 | 본인, 그 과정 강사·보조 |
| `users.email_verified`·`image`·`role`·`banned`·`ban_reason`·`ban_expires` | 인증 여부, 외부 로그인 프로필 사진 주소(공급자가 줄 때), 관리 표시 | 인증 | 수동 | 서버 관리자 |
| `users.is_anonymous` | PIN 익명 여부 | 권한 판단 | 수동 | 서버 |
| `users.account_kind`·`created_by_course_id` | 강사/수강생, 명단으로 만든 과정 | 권한·계정 소유 | 수동 | 서버 |
| `users.consent_at`·`consent_terms_url`·`consent_privacy_url`·`consent_min_age`·`consent_version` | 가입 동의 시각과 그때의 약관·처리방침 주소·판·최소 나이 확인(스스로 만든 계정만 — `docs/okf/auth-and-access.md` "가입 동의") | 동의 증빙 | 수동(계정과 함께) | 서버 관리자 |
| `users.is_owner` | 서버 관리자 표시(첫 설정 강사 — `/admin/audit` 를 볼 수 있음) | 권한 | 수동 | 서버 |
| `users.created_at`·`updated_at` | 시각 | 기록 | 수동 | 서버 관리자 |
| `accounts.password` | 비밀번호 해시(scrypt — 원문은 저장하지 않음) | 로그인 | 수동 | 아무도 원문을 볼 수 없음 |
| `accounts.account_id`·`provider_id`·`access_token`·`refresh_token`·`id_token`·`scope`·`*_expires_at` | 외부 로그인 공급자의 사용자 번호와 토큰 | 외부 로그인 | 수동 | 서버 관리자 |
| `sessions.ip_address`·`user_agent`·`token`·`expires_at`·`impersonated_by` | 로그인 세션의 접속 IP·브라우저 정보 | 로그인 유지·보안 | 만료돼도 행은 남음(로그아웃·비밀번호 초기화 때 삭제) | 서버 관리자 |
| `verifications.identifier`·`value` | 외부 로그인 진행 상태 등 일회용 값 | 인증 절차 | 만료 시각 있음(행 정리는 Better Auth 가 할 때) | 서버 |

## 과정·학습

| 테이블.칸 | 무엇 | 목적 | 보관 | 볼 수 있는 사람 |
|---|---|---|---|---|
| `course_members.user_id`·`role`·`perms` | 누가 어느 과정에 어떤 역할로 | 소속·권한 | 수동 | 그 과정 강사·보조, 본인 |
| `quiz_attempts.user_id`·`answers`·`score`·`started_at`·`submitted_at`·`forced` | 퀴즈 답안·점수·응시 시각 | 평가 | 수동 | 본인, 강사·quiz 보조 |
| `files.owner_id`·`name`·`size`·`kind` + `files/<과정>/<파일>` | 올린 파일과 원래 이름 | 자료 공유 | 수동(지우면 파일도 삭제) | 공개 범위에 따라 과정 참여자 |
| `messages.author_id`·`text`·`file_id`·`created_at` | 채팅·DM·스레드 글 | 소통 | 수동 | 채널 참여자(DM 은 두 사람) |
| `reactions.user_id`·`emoji` | 반응 | 소통 | 수동 | 채널 참여자 |
| `channel_members.user_id` | DM 참여자 | 소통 | 수동 | DM 참여자 |
| `courses.*` | 과정 이름·기간·PIN·입장 비밀번호 해시·실습 패키지 설정 | 운영 | 수동 | 강사(PIN 입장자는 이름만) |
| `annotations.owner_id`·`data`·`created_at`(+ `course_id`·`deck_file_id`·`page`) | 판서 획(좌표·색·텍스트 판서의 글자). `owner_id` 가 비어 있으면 강사(공유) 판서, 있으면 그 사람의 **개인 필기**(텍스트 도구로 쓴 메모 포함) | 강의·복습(다시보기) | 교안 파일을 바꾸거나 지우면 그 교안의 판서 **자동** 삭제, 과정에서 빠지면 그 사람의 개인 필기 **자동** 삭제, 과정을 지우면 함께. 그 밖은 수동 | 공유 판서: 과정 참여자 전원(교안 기능이 켜져 있을 때). 개인 필기: 본인만(화면·API 모두 — 강사도 화면으로는 볼 수 없고 서버 관리자만 DB 로) |
| `course_env.name`·`value_enc` | 과정 환경 변수(강사가 정한 이름과 값 — API 키 같은 비밀일 수 있음). 값은 암호문(AES-256-GCM, 키는 `secret`/`AXLAB_SECRET` 에서 유도) | 실습 `.env` | 수동(과정 설정에서 지우기·과정 삭제 시 함께) | 값: 그 과정 강사만("값 보기"). 이름 목록: 강사·보조강사(보조강사 화면에는 탭이 없지만 API 로 읽힘). 앉은 교육생에게는 자기 PC `.env` 로 전달 |
| `course_keys.key_enc`·`last4` | 과정 OpenRouter 관리 키(암호문)·끝 4자리 | 학습자 키 발급 | 수동 | 끝 4자리: 강사·보조. 원문: 아무도 화면으로 볼 수 없음 |
| `learner_keys.user_id`·`key_enc`·`hash`·`last4`·`limit_usd`·`state`·`issued_at` | 학습자별 OpenRouter 키(암호문)·OpenRouter 쪽 키 식별자·한도·회수 여부 | 실습용 API 키 | 회수해도 행은 남음(다시 발급하면 덮어씀). 수동 | 끝 4자리·사용량: 강사·보조. 키 원문: 그 학습자 PC 의 `.env` 로만 |
| `course_materials.*` + `files/<과정>/materials-<id>.tar.gz` | 실습 자료 묶음(강사가 올린 파일)·올린 사람·크기·sha256 | 실습 자료 배포 | 새로 올리면 이전 묶음 파일 **자동** 삭제(행은 버전 때문에 남음). 수동 | 강사·보조, 앉은 자리의 client |

## 실습 자리(교육생 PC client)

| 테이블.칸 | 무엇 | 목적 | 보관 | 볼 수 있는 사람 |
|---|---|---|---|---|
| `devices.name`·`hostname`·`os`·`ide` | 교육생 PC 이름·호스트 이름·OS·IDE(호스트 이름에 사람 이름이 들어 있을 수 있음) | 자리 구분 | 페어링 안 된 자리는 1시간 뒤 **자동** 삭제, 그 밖은 수동 | 앉은 과정의 강사·보조 |
| `devices.registered_ip`·`created_at`·`last_seen_at`·`paired_at`·`revoked_at` | 등록 IP·시각 | 남용 제한 | 위와 같음 | 서버 관리자 |
| `devices.token_hash`·`pair_code_hash` | 자리 토큰·페어 코드의 SHA-256 | 인증 | 위와 같음 | 아무도 원문을 볼 수 없음 |
| `device_seats.user_id`·`device_id`·`course_id`·`started_at`·`ended_at` | 누가 언제 어느 자리에 앉았나 | 실습 화면 권한 | 수동 | 그 과정 강사·보조 |
| `lab_ports.lab_id` | 포트 장부(자리 번호만, 사람 정보 없음) | 실습 출처 | 수동 | 서버 |

**실습 환경 원격 열람**: 서버는 교육생 IDE 의 내용(코드·파일·터미널 출력)을 DB 에 저장하지 않고 터널로 중계만 한다. 강사·보조강사가 자리를 열면(실습 티켓 발급 때) 감사 기록 `lab.staff_open` 이 남고, 교육생은 학습 화면 "내 실습 칸을 연 기록"에서 본다(아래 "감사 기록"). 다만 그 과정의 강사·보조강사는 앉아 있는 자리의 실습 환경을 열 수 있고, 연 동안에는 교육생 PC 의 그 교육생 OS 계정 권한으로 작업 폴더 파일을 보고 명령을 실행할 수 있다(교육생 화면에 "강사가 보고 있음" 표시). 처리방침·수업 안내에 이 사실을 적는다(`privacy-notice-template.md` "실습 자리").

## RunPod 실습 (과정 실습 방식이 RunPod 일 때)

| 테이블.칸·파일 | 무엇 | 목적 | 보관 | 볼 수 있는 사람 |
|---|---|---|---|---|
| `course_keys`(provider `runpod`)`.key_enc`·`last4` | 강사의 RunPod API 키(암호문)·끝 4자리 | 파드 만들기·지우기 | 수동(관리 키 탭에서 지우기) | 끝 4자리: 강사·보조. 원문: 아무도 화면으로 볼 수 없음 |
| `course_runpod.*` | 이미지·GPU·디스크·보존 방식·S3 주소·버킷·접근 키 id·**비밀 키(암호문)**·끝 4자리·볼륨 데이터센터·비용 안전장치·예약·마지막으로 쓴 AXLAB 출처 | 실습 설정 | 수동(보존 방식을 바꾸면 S3 칸은 지움) | 강사·보조(비밀 키는 끝 4자리만) |
| `runpod_pods.user_id`·`pod_id`·`name`·`image`·`gpu_type`·`cloud_type`·`cost_per_hr`·`started_at`·`last_activity_at`·`last_seen_at`·`stopped_at`·`stop_reason`·`ready_at`·`attempt`·`lab_origin` | 누가 언제 어떤 파드를 얼마 동안 썼나(비용 추정), 마지막 활동 시각 | 비용 안전장치·대시보드 | 파드를 꺼도 행은 남음(누적 비용 추정). 수동 | 강사·보조(본인은 자기 상태만 — 비용 없음) |
| `runpod_volumes.user_id`·`volume_id`·`data_center_id`·`size_gb`·`created_at` | 교육생 네트워크 볼륨 기록 | 작업 보존 | 강사가 볼륨을 지우면 함께 삭제 | 서버 |
| `runpod_orphan_volumes.volume_id`·`name`·`course_id`·`user_id`·`key_course_id`·`first_seen_at`·`last_seen_at` | 맞추기가 찾은 기록에 없는 네트워크 볼륨(과정·교육생은 이름으로 짐작) | 비용 누수 막기(보이고 지울 수 있게) | 강사·서버 관리자가 지우거나 RunPod 에서 사라지면 삭제 | 서버 |
| `runpod_pyproject.*` | 강사가 올린 `pyproject.toml`·`uv.lock` | 파드 환경 구성 | 수동(지우기) | 강사·보조 |
| 데이터 폴더 `runpod-server-id`·`runpod-fetch/` | 이 서버의 파드 이름 접두사 id(사람 정보 없음) / 공개 주소 전달용 자료 사본(바뀐 뒤 24시간) | 고아 파드 찾기 / 파드에 자료 전달 | `runpod-fetch/` 는 **자동**(24시간 뒤) | 서버 |

**파드 안의 것**: 교육생이 파드에서 만든 파일(노트북·코드), 실습 자료, 파드 env(아래 "외부로 보내는 것"), 그리고 교육생이 파드에서 직접 설치한 AI 도구(Codex·Claude 등)에 로그인하면 그 로그인 토큰(기본 제공 이미지에는 AI 도구가 없다)(`/workspace/.lms-home` — S3 보존이면 스냅샷에 포함, 볼륨 보존이면 볼륨에 남음). 서버는 파드 내용을 저장하지 않는다. **파드에는 인증이 없어** 파드 주소를 아는 사람은 이것을 모두 볼 수 있다(사용자가 받아들인 위험 — README "RunPod 실습").

## 감사 기록

| 테이블.칸 | 무엇 | 목적 | 보관 | 볼 수 있는 사람 |
|---|---|---|---|---|
| `audit_events.at`·`actor_user_id`·`actor_label`·`actor_kind`·`ip`·`course_id`·`action`·`target_type`·`target_id`·`summary`·`meta` | 누가(사용자 id·그때의 표시 이름·계정 종류)·언제·어느 IP 에서 무엇을 했나 — 로그인 성공·실패(실패는 입력한 아이디 대신 있는 계정 또는 '알 수 없는 사용자'), 첫 설정·강사 가입, PIN 입장, 과정 설정 변경(바뀐 칸 **이름만**, 값 없음 — 환경 변수도 이름만), 명단·비밀번호 초기화, 자료·교안, 퀴즈 공개·마감, 착석·자리 폐기, 강사의 실습 칸 열기(10분 묶음) 등. 비밀값 모양은 저장 전 `[가림]` | 보안·분쟁 확인, 교육생의 열람 기록 확인 | `axlab.yaml` `audit.retention_days`(기본 **365일**)가 지나면 **자동** 삭제(서버가 주기적으로). 앱에는 고치거나 지우는 기능 없음 | 과정 기록: 그 과정 강사(과정 설정 "감사 기록"·CSV). 서버 기록(과정 없음): 서버 관리자(`/admin/audit`). 자기 자리를 연 기록: 그 교육생. 서버 관리자는 DB 로 전부 |

## 메모리에만(재시작하면 사라짐)

| 무엇 | 목적 | 보관 |
|---|---|---|
| 로그인·PIN·첫 설정·자리 등록 시도 기록(IP 별 시각) | 시도 제한 | 창 길이(최대 10분) 뒤 자동 |
| 자리 자원 보고(CPU·메모리·디스크·GPU 사용률) | 강사 자리 대시보드 | 착석이 끝나면 자동 |
| 소켓 연결(누가 접속 중인지) | 실시간 소통 | 연결이 끊기면 자동 |

## 파일·로그

| 무엇 | 목적 | 보관 |
|---|---|---|
| `axlab.yaml` 의 `operator`(운영 주체·연락처·개인정보 보호책임자 이름·이메일) | 로그인 화면 표시 | 운영자가 관리(공개 정보로 쓰려고 적는 값) |
| `logs/axlab.log`(+ 회전본 `axlab.log.1`…) | 서버 운영 로그(JSON 한 줄씩): **접근 로그**(시각·요청 id·메서드·경로 — 쿼리 없음·상태·처리 시간·**접속 IP**), 경고·오류(오류 메시지·스택에 요청 값이 섞일 수 있음), 일부 동작 기록(사용자 id·과정 id). 비밀번호·토큰·키·쿠키·설정 코드는 키 이름과 값 모양으로 `[가림]` | 장애 조사·보안 | 10MB 마다 회전해 5개까지(`AXLAB_LOG_MAX_BYTES`·`AXLAB_LOG_FILES`) — 오래된 것은 **자동**으로 밀려 지워짐. 정확한 기간은 접속량에 따라 다름 |
| 표준 출력 | 시작 배너(접속 주소·설정 코드)·`[경고]`·`[오류]` | 운영자 안내 | OSS 는 파일로 남기지 않는다 — 운영자가 리디렉션하면 그 정책을 따름 |
| 동의 쿠키 `axlab_consent`(브라우저) | 외부 로그인 첫 로그인 동의 전달(동의 시각·주소, 서명) | 10분 |
| 세션 쿠키(브라우저) | 로그인 유지 | Better Auth 기본(만료·로그아웃) |

## 교육생 PC(client)에 남는 것

| 위치 | 무엇 | 보관 |
|---|---|---|
| `~/.axlab/client.json`(0600) | 서버 주소·자리 토큰 | `axlab client leave` 또는 수동 삭제 |
| `~/axlab/<과정>/<사람>/` | 교육생 작업 폴더(노트북·코드), IPython·터미널 기록, 강사가 배포한 실습 자료(없는 파일만 풀림) | 교육생·PC 관리자가 지움 |
| `~/axlab/<과정>/<사람>/.env`(POSIX 0600) | **과정 환경 변수 값**(강사가 정한 비밀일 수 있음)과 그 학습자의 **OpenRouter 키**. 서버가 착석 때·설정이 바뀔 때 다시 씀 | 교육생·PC 관리자가 지움. 서버에서 값을 지워도 이미 쓰인 파일은 다음 동기화 때까지 남고, 자리를 떠난 PC 에는 남는다 — OpenRouter 키는 과정 설정에서 **회수**해야 무효가 됨 |
| `~/axlab/<과정>/<사람>/.axlab/`(과정 venv·`materials.json`) | 실습 패키지 venv, 받은 자료 버전·실패 목록 | 위와 같음 |
| `~/axlab/.logs/client.log`(+ 회전본, 0600) | client 로그(서버 주소·자리·IDE 상태·오류). 자리 토큰·`.env` 값·키 모양은 `[가림]` | 2MB × 3 회전, 그 밖은 교육생이 지움 |

## 외부로 보내는 것

| 받는 곳 | 언제 | 무엇 | 보내지 않는 것 |
|---|---|---|---|
| OpenRouter(`openrouter.ai`, `AXLAB_OPENROUTER_API` 로 바꿀 수 있음) | 강사가 과정에 OpenRouter 관리 키를 저장·확인할 때, 학습자 키를 발급·조회·회수할 때 | 관리 키(인증 머리글), 학습자 키 이름 `axlab-<과정 id 해시 8자>-<사용자 id 해시 8자>`, 한도(USD) | 이름·이메일·닉네임 등 사람을 알아볼 정보. 학습자가 그 키로 보내는 요청은 학습자 PC 에서 OpenRouter 로 바로 가며 서버를 지나지 않는다 |
| 외부 로그인 공급자(운영자 설정) | 그 공급자로 로그인할 때 | 표준 OIDC/OAuth2 요청 | — |
| RunPod(`api.runpod.io`, 강사의 RunPod 계정) | 교육생이 실습을 열 때·모두 시작·예약, 정지·정리, 1분마다 상태 확인 | 파드 이름 `axlab-<서버 id>-<기록 id>`·볼륨 이름 `axlab-<서버 id>-vol-<과정·교육생 id 해시 12자>`(사람 이름 없음), 이미지·GPU·디스크, **파드 env** — 과정 환경 변수 값 전부, 그 교육생의 OpenRouter 학습자 키, 자료·pyproject·스냅샷의 서명 주소(7일), AXLAB 출처(`LMS_ORIGIN`). 파드 안에는 **교육생 작업물**(파일·노트북·터미널 기록)이 생기고, 네트워크 볼륨 보존이면 볼륨에 남는다 | 이름·이메일·닉네임, RunPod 키 외의 AXLAB 비밀값(세션·S3 비밀 키 — S3 는 서명 주소만) |
| S3 호환 저장소(강사가 정한 주소·버킷 — S3 보존일 때) | 파드가 5분마다·꺼질 때(이미지), 서버가 자료가 바뀔 때 | **교육생 작업 스냅샷** `<접두사>/<과정 id>/<교육생 id>/workspace.tar.gz`(작업 폴더 전체 — 위 로그인 토큰 포함, 파일당 50MB 까지), 과정 실습 자료·`pyproject.toml`·`uv.lock`(`…/<과정 id>/shared/`) | 이름·이메일(키 경로는 id) |

**RunPod·S3 쪽 보관**: 파드는 정지(교육생·강사)·유휴·최대 수명·모두 종료·예약 끝·과정에서 빼기 때 **삭제**된다(파드의 파일·env 도 함께). 네트워크 볼륨은 강사가 자리 탭 **실습 볼륨**(한 명·모두 지우기)이나 과정 설정 **교육생 볼륨 모두 지우기**로 지울 때까지 남는다 — 명단에서 빼도 볼륨은 남지만 '과정에서 빠진 교육생'으로 표시되고 강사에게 하루 한 번 알린다. 맞추기가 찾은 기록에 없는 볼륨(`runpod_orphan_volumes` — 볼륨 id·이름·짐작한 과정/교육생 id)은 강사·서버 관리자가 지울 때까지 남는다. S3 스냅샷·자료는 **AXLAB 이 지우지 않는다** — 운영자(강사)가 저장소에서 `<접두사>/<과정 id>/` 를 지우거나 수명 규칙을 둔다. 서버(데이터 폴더)를 먼저 지우면 볼륨은 RunPod 콘솔에서 `axlab-` 이름으로 찾아 직접 지운다. RunPod·S3 제공자 쪽 로그·백업은 그 제공자의 정책을 따른다.

OpenRouter·RunPod·S3 저장소를 쓰면 운영자가 처리방침의 위탁·국외 이전 항목을 검토한다(`privacy-notice-template.md` 3장).

## 계정 종류별 동의 책임

- **스스로 만드는 계정**(첫 설정 강사, `AXLAB_ALLOW_SIGNUP` 강사 가입, 외부 로그인 첫 로그인): `axlab.yaml` 의 `legal.terms_url`·`privacy_url`·`min_age` 를 두면 서버가 동의를 받고 `users.consent_*` 에 남긴다.
- **강사가 명단으로 만든 수강생 계정**과 **PIN 익명 입장**: 동의 칸이 없다. 수강생 정보를 입력·배포하는 강사(와 그 강사에게 서버를 맡긴 운영자)가 수업 전에 고지·동의를 받는다. 만 14세 미만 수강생이면 법정대리인 동의도 운영자 책임이다.
