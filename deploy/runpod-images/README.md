# RunPod 실습 이미지

RunPod 실습(README "RunPod 실습")이 쓰는 통합 이미지의 빌드 소스입니다. 한 파드에서 JupyterLab(8888)과 code-server(8080)를 함께 띄웁니다. 리눅스 amd64 전용입니다.

| 폴더 | 내용 |
|---|---|
| `base/` | Ubuntu 24.04(CPU) 또는 CUDA 12.8(GPU), Python 3.12, 해시로 고정한 Jupyter·torch 2.11.0 |
| `common/` | 파드 시작 스크립트 — 작업 복원, 실습 자료 풀기, 패키지 설치, 5분마다 저장 |
| `codeserver/` | code-server 4.141.1 과 고정 버전 확장(Python·Jupyter·한국어팩) |
| `jupyter/`, `lab/` | JupyterLab 설정, 두 도구를 함께 띄우는 래퍼 |

## 직접 만들기

```bash
bash deploy/runpod-images/build.sh cpu <레지스트리>/<이름>-cpu:<태그>
bash deploy/runpod-images/build.sh gpu <레지스트리>/<이름>-gpu:<태그>   # 이미지 약 13GB
```

만든 이미지를 공개 레지스트리에 올리고 `src/lib/runpod.ts` 의 `RUNPOD_IMAGES` 이름을 바꾼 뒤 서버를 다시 빌드합니다. 화면에서 다른 이미지를 넣는 기능은 없습니다. 태그를 덮어쓰지 말고 새 태그를 쓰세요.

- AI 코딩 도구는 담지 않습니다. 까닭은 `docs/okf/known-limits.md`.
- 이미지에는 비밀번호·토큰·서버 주소를 넣지 않습니다. 서버가 파드 환경 변수로 넘깁니다(`LMS_ORIGIN`, `WS_*`).
- 토큰 없이 뜨므로 파드 주소를 아는 사람은 누구나 쓸 수 있습니다. `JUPYTER_TOKEN`·`PASSWORD` 를 주면 인증을 켜지만 AXLAB 실습 칸은 이 값을 쓰지 않습니다.
