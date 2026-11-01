# 개인정보 항목 목록 (AXLAB OSS)

AXLAB OSS 서버가 저장하는 개인정보를 테이블·칸 단위로 정리한 운영자용 자료다. 정본은 `src/server/db/schema.ts`(드리즐 스키마)와 데이터 폴더 구성(`docs/okf/architecture.md` "데이터")이며, 스키마가 바뀌면 이 문서도 같은 브랜치에서 고친다. 개인정보 처리방침을 쓸 때는 `docs/privacy-notice-template.md` 를 함께 본다.

- **처리 주체**: OSS 를 설치해 운영하는 사람·기관(운영자)이다. 주식회사 똑똑한청년들은 OSS 설치본의 데이터를 받거나 보지 않는다. OSS 는 외부 전송(텔레메트리 포함)을 하지 않으며 Better Auth 텔레메트리도 꺼 두었다.
- **위치**: 모두 `AXLAB_DATA_DIR`(기본 `./data`, 설치 패키지는 `~/axlab-data`) 한 폴더 안에 있다. `axlab.db`(SQLite), `files/`, `secret`, `setup-code`, `axlab.yaml`. 예외는 교육생 PC 의 client 파일(맨 아래 표).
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
| `courses.*` | 과정 이름·기간·PIN·입장 비밀번호 해시 | 운영 | 수동 | 강사(PIN 입장자는 이름만) |

## 실습 자리(교육생 PC client)

| 테이블.칸 | 무엇 | 목적 | 보관 | 볼 수 있는 사람 |
|---|---|---|---|---|
| `devices.name`·`hostname`·`os`·`ide` | 교육생 PC 이름·호스트 이름·OS·IDE(호스트 이름에 사람 이름이 들어 있을 수 있음) | 자리 구분 | 페어링 안 된 자리는 1시간 뒤 **자동** 삭제, 그 밖은 수동 | 앉은 과정의 강사·보조 |
| `devices.registered_ip`·`created_at`·`last_seen_at`·`paired_at`·`revoked_at` | 등록 IP·시각 | 남용 제한 | 위와 같음 | 서버 관리자 |
| `devices.token_hash`·`pair_code_hash` | 자리 토큰·페어 코드의 SHA-256 | 인증 | 위와 같음 | 아무도 원문을 볼 수 없음 |
| `device_seats.user_id`·`device_id`·`course_id`·`started_at`·`ended_at` | 누가 언제 어느 자리에 앉았나 | 실습 화면 권한 | 수동 | 그 과정 강사·보조 |
| `lab_ports.lab_id` | 포트 장부(자리 번호만, 사람 정보 없음) | 실습 출처 | 수동 | 서버 |

**실습 환경 원격 열람**: 서버는 교육생 IDE 의 내용(코드·파일·터미널 출력)을 DB 에 저장하지 않고 터널로 중계만 한다. 다만 그 과정의 강사·보조강사는 앉아 있는 자리의 실습 환경을 열 수 있고, 연 동안에는 교육생 PC 의 그 교육생 OS 계정 권한으로 작업 폴더 파일을 보고 명령을 실행할 수 있다(교육생 화면에 "강사가 보고 있음" 표시). 처리방침·수업 안내에 이 사실을 적는다(`privacy-notice-template.md` "실습 자리").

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
| 표준 출력 로그 | 서버 배너·경고·오류(요청 로그는 남기지 않음, 오류 스택에 요청 값이 섞일 수 있음) | OSS 는 파일로 남기지 않는다 — 운영자가 리디렉션하면 그 정책을 따름 |
| 동의 쿠키 `axlab_consent`(브라우저) | 외부 로그인 첫 로그인 동의 전달(동의 시각·주소, 서명) | 10분 |
| 세션 쿠키(브라우저) | 로그인 유지 | Better Auth 기본(만료·로그아웃) |

## 교육생 PC(client)에 남는 것

| 위치 | 무엇 | 보관 |
|---|---|---|
| `~/.axlab/client.json`(0600) | 서버 주소·자리 토큰 | `axlab client leave` 또는 수동 삭제 |
| `~/axlab/<과정>/<사람>/` | 교육생 작업 폴더(노트북·코드), IPython·터미널 기록 | 교육생·PC 관리자가 지움 |

## 계정 종류별 동의 책임

- **스스로 만드는 계정**(첫 설정 강사, `AXLAB_ALLOW_SIGNUP` 강사 가입, 외부 로그인 첫 로그인): `axlab.yaml` 의 `legal.terms_url`·`privacy_url`·`min_age` 를 두면 서버가 동의를 받고 `users.consent_*` 에 남긴다.
- **강사가 명단으로 만든 수강생 계정**과 **PIN 익명 입장**: 동의 칸이 없다. 수강생 정보를 입력·배포하는 강사(와 그 강사에게 서버를 맡긴 운영자)가 수업 전에 고지·동의를 받는다. 만 14세 미만 수강생이면 법정대리인 동의도 운영자 책임이다.
