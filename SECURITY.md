# 보안 정책 (Security Policy)

## 지원 버전

| 버전 | 보안 수정 |
|---|---|
| 1.x 최신 릴리스 | 지원 |
| 1.0.0 미만(사전 공개판) | 지원하지 않음 — 1.x 로 올려 주세요 |

보안 수정은 최신 1.x 릴리스에 담아 배포합니다. 서버·Python client(`axlab`)·서버 번들(`axlab-server`)은 같은 버전 번호를 씁니다.

## 취약점 신고

**공개 이슈·토론·풀 리퀘스트에 올리지 마세요.** 다음 중 하나로 알려 주세요.

- 이메일: **contact@ddok.ai** (제목에 `[AXLAB security]`)
- GitHub 저장소의 **Private vulnerability reporting**(Security 탭 → "Report a vulnerability") — 공개 저장소가 열리면 사용할 수 있습니다

담아 주시면 좋은 것: 영향받는 버전, 재현 절차(최소 예), 영향(무엇을 읽거나 바꿀 수 있는지), 가능하면 고칠 방향. 한국어·영어 모두 받습니다.

## 처리 절차

1. **영업일 3일 안에** 받았다고 답합니다.
2. 재현·영향을 확인해 심각도와 예상 일정을 알려 드립니다.
3. 수정 릴리스를 낸 뒤 `CHANGELOG.md` 의 Security 항목과 (해당하면) GitHub Security Advisory 로 공개합니다. 원하시면 신고자를 감사 명단에 올립니다.

수정이 나오기 전까지 내용을 공개하지 않도록 협조를 부탁드립니다(보통 90일 안에 해결을 목표로 합니다).

## 범위

범위에 드는 것:

- 서버(`server.ts`, `src/`): 인증·세션·권한, 과정·명단·퀴즈·자료·소통 API, socket.io, 첫 설정, 외부 로그인
- 실습 경로: 실습 터널(`/tunnel`)·실습 프록시·자리마다 다른 출처 격리·실습 티켓·쿠키
- 수강생 client(`cli/python`, PyPI `axlab`): 터널, 로컬 IDE 중계, IDE 토큰·자식 환경 변수 처리, 작업 폴더
- 설치 경로: `/join`·`/join.ps1` 스크립트, 설치 패키지(`axlab`·`axlab-server` wheel), `deploy/Dockerfile`

범위 밖이거나 이미 알려진 것:

- 교육장 LAN 의 평문 http 로 인한 도청·변조(문서와 서버 배너에 명시된 설계 한계 — https 리버스 프록시로 운영 가능)
- 강사·보조강사가 수강생 실습 환경(그 PC OS 계정의 코드·터미널)을 열 수 있는 것(기능)
- 여러 수강생이 같은 OS 계정을 쓰는 공용 PC 에서 사람 사이 격리
- 운영자가 직접 띄운 서드파티 IDE(Jupyter·VS Code·code-server) 자체의 취약점 — 해당 프로젝트에 신고해 주세요
- 서비스 거부를 위한 대량 요청, 사회공학, 물리 접근

알려진 남은 위험 목록: [`docs/okf/security-controls.md`](docs/okf/security-controls.md), [`docs/okf/known-limits.md`](docs/okf/known-limits.md).
