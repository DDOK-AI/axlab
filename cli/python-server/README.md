# axlp-server

AXLP 서버 번들(Next.js standalone 빌드 + 서버 실행 파일 + 마이그레이션)입니다. 직접 설치하지 않습니다 — 강사 PC 에서

```bash
uvx --python ">=3.11.5,<3.15" "axlp[server]==1.0.0"
```

를 실행하면 `axlp`(실행기)과 Node 런타임(`nodejs-wheel-binaries`)과 함께 설치됩니다. 데이터는 `~/axlp-data`(`AXLP_DATA_DIR` 로 변경).

운영체제별 wheel 입니다. 내 PC 에 맞는 wheel 이 없다는 오류가 나면 [저장소 안내](https://github.com/DDOK-AI/axlp#readme)의 Docker·소스 실행을 쓰세요.
