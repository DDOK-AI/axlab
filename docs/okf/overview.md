---
type: Service
title: AXLAB OSS — 개요
description: 강사 PC 한 대에서 혼자 돌아가는 실시간 강의·실습 서버(AXLAB OSS)의 범위와 상태, 다른 개념 문서로 가는 입구
resource: README.md
tags: [axlab, oss, lms, nextjs]
timestamp: 2026-11-02
---

# 무엇인가

AXLAB 은 강사를 위한 실시간 강의·실습 플랫폼이다. 이 번들은 누구나 설치해 쓰는 **OSS 에디션**(Apache-2.0)을 다룬다.

| 항목 | 내용 |
|---|---|
| 형태 | 강사 PC(또는 교육장 서버 한 대)에서 띄우고, 수강생은 같은 Wi-Fi 에서 `http://<강사 PC IPv4>:<포트>` 로 접속 |
| 설치 | 강사 `uvx "axlab[server]==<버전>"` 한 줄(PyPI `axlab` + `axlab-server` + Node 런타임 wheel), 수강생 PC 는 강사 서버의 `/join` 한 줄. 또는 Docker·소스 실행 |
| 인증·데이터 | 앱 내장 인증(Better Auth) + SQLite, 데이터 폴더 하나. 외부 서비스 의존 없음 |
| 지원 플랫폼(v1) | 서버 Windows 10+ x64, macOS 13+ arm64·x64, Linux glibc x64·arm64. 수강생 client 는 Python 3.11~3.14 가 되는 곳 |

axlab.run 은 별도의 관리형 플랫폼 이름이다 — OSS 설치·문서·패키지는 거기에 기대지 않는다.

# 범위

v1 은 세 가지에 집중한다 — **강의 교안 + 판서**, **실습 화면**, **기본 평가(퀴즈)**. AI 튜터와 평가 리더보드는 v1 범위 밖이다(2026-11-01 결정 — [결정](/decisions.md)).

- 저장: SQLite(데이터 폴더 하나), Drizzle 마이그레이션(앞으로만)
- 첫 실행 설정(`/setup` — 설정 코드는 늘 필요, 서버 PC 에서는 배너의 `/setup#code=…` 링크가 칸을 채움)
- 로그인: 강사 계정, 강사가 등록한 수강생 계정(초기 비밀번호는 강사가 지정), PIN+닉네임 익명 입장, 운영자 설정 외부 로그인(OIDC/OAuth2 — 공개 도메인 필요). 표시 이름 변경(`PATCH /api/me`)
- 과정·소속·PIN 입장, 명단(CSV)·비밀번호 초기화·보조강사 권한, 과정 기능 on/off(서버 강제)
- 교안: PDF(로컬 pdf.js)·HTML 단일 파일/zip(sandbox), 쪽 공유
- 판서: 교안 위 떠 있는 도구막대(펜·형광펜·직선·네모·텍스트·지우개·선택), 강사 공유 판서(진행 중 획까지 실시간) + 수강생 개인 필기, 실행 취소/다시, 한글 입력에서도 되는 단축키, 따라가기·보기 스위치, 쪽마다 다시보기
- 퀴즈: 서버 채점, 정답 비공개, 임시 저장, 마감 시 강제 제출
- 자료: 업로드·내려받기, 제출함
- 실시간 소통: 채널·DM·스레드·반응(socket.io)
- 시험: vitest·client pytest·설치 시험(5개 플랫폼 CI)·브라우저 E2E 스모크(`pnpm e2e`)
- 실습 릴레이: 수강생 PC client 의 역방향 터널, 자리·착석, 자리마다 다른 출처의 실습 화면(LAN 포트 또는 자기 도메인), 강사 자리 화면·자리 폐기
- 실습 준비물: 과정 환경 변수(암호화 저장 → 교육생 `.env`), 실습 자료(tar.gz → 없는 파일만 풀기), 실습 패키지(묶음 + 직접 추가 → 과정 venv·커널·VS Code), OpenRouter 관리 키·학습자 키 — 터널 course 프레임(규약 2)으로 전달
- 감사 기록(과정·서버·교육생 자신의 실습 칸 열람 기록)·구조화 로그(비밀값 가림), 내 정보 창·자료 미리보기
- 운영 설정 파일 `axlab.yaml`(운영자·약관/처리방침·가입 동의·최소 나이·공지), 서드파티 고지 화면 `/licenses`
- 모든 시각 KST

남은 제약과 다음 단계: [알려진 제약](/known-limits.md).

# 관련 개념

- 구조: [아키텍처](/architecture.md)
- 인증·권한: [인증과 접근 제어](/auth-and-access.md)
- 보안 장치: [보안 통제](/security-controls.md)
- 도메인 규칙(퀴즈·자료·소통): [도메인 규칙](/domain-rules.md)
- 실행·배포: [운영 플레이북](/operations.md)
- 개발 규약: [개발 관리 규약](/engineering-practices.md)
- 결정 이력: [결정](/decisions.md)
- 남은 일: [알려진 제약과 다음 단계](/known-limits.md)

