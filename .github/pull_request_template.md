## 무엇을 왜

<!-- 바꾼 내용과 이유. 관련 이슈: #번호 -->

## 확인

- [ ] `pnpm test` 와 `pnpm lint` 통과
- [ ] `cd cli/python && uv run --extra client pytest -q` 통과(Python·설치 관련을 바꿨다면)
- [ ] 동작이 바뀌면 `CHANGELOG.md` `[Unreleased]` 와 관련 `docs/okf/` 문서를 함께 고침
- [ ] 의존성을 바꿨다면 정확한 버전 고정 + `node scripts/third-party-notices.mjs` 결과를 같은 커밋에
- [ ] 화면을 바꿨다면 스크린샷(개인정보·IP 가림)

## 보안 영향

<!-- 인증·권한·쿠키·터널·실습 프록시·/join 을 건드렸다면: 어떤 위협을 어떻게 막는지. 없으면 "없음" -->

기여한 코드는 Apache-2.0 으로 제공됩니다(CONTRIBUTING.md "라이선스").
