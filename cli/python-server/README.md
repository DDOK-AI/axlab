# axlab-server

AXLAB 서버 번들(Next.js standalone 빌드 + 서버 실행 파일 + 마이그레이션)입니다. 직접 설치하지 않습니다 — 강사 PC 에서

```bash
uvx --python ">=3.11,<3.15" "axlab[server]==1.0.0"
```

를 실행하면 `axlab`(실행기)과 Node 런타임(`nodejs-wheel-binaries`)과 함께 설치됩니다. 데이터는 `~/axlab-data`(`AXLAB_DATA_DIR` 로 변경).

OS·아키텍처별 wheel(macOS arm64·x64, Linux x64·arm64 glibc, Windows x64)이며 레포 루트의 `scripts/build-server-bundle.mjs` 로 만듭니다.
