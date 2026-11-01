# AXLAB OSS 지식 번들

AXLAB OSS 에디션의 설계·운영 지식. OKF v0.1 형식, 링크는 이 폴더(`docs/okf/`) 기준 절대 경로.

## 개요
* [AXLAB OSS — 개요](/overview.md) - 범위·지원 플랫폼·상태와 다른 개념으로 가는 입구

## 구조와 규칙
* [아키텍처](/architecture.md) - server.ts + Next + socket.io 프로세스 구조, 데이터 폴더, 모듈 배치
* [인증과 접근 제어](/auth-and-access.md) - 계정 종류, 과정 역할·권한, 계정 소유, 외부 로그인 제약
* [보안 통제](/security-controls.md) - 접속 IP 결정, 시도 제한, 출처 검사, 파일·소켓 보호, 남은 위험
* [도메인 규칙](/domain-rules.md) - 과정·PIN·퀴즈 강제 제출·자료 공개·소통 규칙

## 운영
* [개발 관리 규약](/engineering-practices.md) - 모듈 경계, OKF 갱신, SemVer·릴리스, 라이선스·서드파티 고지, 브랜치·커밋·리뷰·테스트, 공개 배포(내보내기·유출 검사)
* [운영 플레이북](/operations.md) - 한 줄 설치, 로컬 실행, 운영 설정 파일(axlab.yaml), 실습 화면 출처, 환경 변수, Docker 배포, 첫 설정, 백업·업그레이드·삭제

## 결정과 로드맵
* [주요 결정](/decisions.md) - 사용자 결정과 동작을 바꾼 실행 판단
* [알려진 제약과 다음 단계](/known-limits.md) - 후속 보강 상태와 다음 단계 후보

