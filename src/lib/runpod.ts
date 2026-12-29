// RunPod 실습 — 서버(src/server/runpod/*)와 화면(과정 설정)이 함께 쓰는 이미지 목록·기본값·범위. 서버 의존 없음(브라우저 번들에 들어간다).
// 이미지는 통합 2종(cpu·gpu — JupyterLab 8888 + code-server 8080 을 한 파드에서 함께 띄움). AI 도구(Claude Code·Codex)는 담지 않는다 — 라이선스 검토 전까지 뺌(docs/okf/known-limits.md), 사용자가 파드에서 직접 설치해 본인 계정으로 쓴다.
// 태그 261108 고정(통합 이미지 첫 판 — 261102b 의 code-server·Jupyter 설정 그대로: 소식 팝업 끔·커널 표시 이름 "Python 3 (AXLAB)").

export const RUNPOD_IMAGE_TAG = '261108';

export type LabBackend = 'client' | 'runpod';
export type RunpodFlavor = 'cpu' | 'gpu';
/** 이미지 종류 — 지금은 통합 이미지 하나(JupyterLab 8888 + code-server 8080 을 한 파드에서 함께 띄우고, 화면이 탭으로 오간다) */
export type RunpodVariant = 'lab';
export type RunpodTool = 'jupyter' | 'vscode';
export type RunpodCloud = 'SECURE' | 'COMMUNITY';
export type RunpodPersistence = 'none' | 's3' | 'volume';

/** 통합 이미지가 파드 안에서 여는 도구와 웹 포트(탭 순서 = 이 순서) */
export const RUNPOD_TOOLS: Readonly<Record<RunpodTool, { port: number; label: string }>> = {
  jupyter: { port: 8888, label: 'Jupyter' },
  vscode: { port: 8080, label: 'VS Code' },
};

export interface RunpodImageInfo {
  image: string;
  flavor: RunpodFlavor;
  variant: RunpodVariant;
  /** 파드 안 대표 웹 포트(첫 도구) */
  port: number;
  /** 파드가 여는 웹 포트 전부 */
  ports: readonly number[];
  /** 과정 설정 셀렉트 박스 항목 — 'Jupyter + VS Code · CPU' 처럼 */
  label: string;
  /** 고르면 아래에 보이는 한 줄 설명 */
  desc: string;
  /** 이미지 풀린 크기(GB, 디스크를 차지하는 양 — 빌드 호스트 docker image ls 측정, 261108 CPU 2.83·GPU 는 실제 측정 뒤 갱신) */
  imageGb: number;
}

const IMAGE_FACTS: Record<RunpodFlavor, { desc: string; imageGb: number }> = {
  cpu: { desc: 'JupyterLab 과 브라우저 VS Code(code-server)를 함께 — 화면에서 탭으로 오가요 · 한국어팩 · Python 확장 · torch 2.11.0 CPU 빌드', imageGb: 2.83 },
  gpu: { desc: 'JupyterLab 과 브라우저 VS Code(code-server)를 함께 — 화면에서 탭으로 오가요 · torch 2.11.0 + CUDA 12.8 · NVIDIA GPU', imageGb: 13 },
};

export const RUNPOD_IMAGES: readonly RunpodImageInfo[] = (['cpu', 'gpu'] as const).map((flavor) => ({
  image: `baem1n/lms-runpod-${flavor}-lab:${RUNPOD_IMAGE_TAG}`,
  flavor,
  variant: 'lab' as const,
  port: RUNPOD_TOOLS.jupyter.port,
  ports: [RUNPOD_TOOLS.jupyter.port, RUNPOD_TOOLS.vscode.port],
  label: `Jupyter + VS Code · ${flavor.toUpperCase()}`,
  ...IMAGE_FACTS[flavor],
}));

export const runpodImageInfo = (image: string): RunpodImageInfo | undefined => RUNPOD_IMAGES.find((i) => i.image === image);

/** GPU 파드는 호스트 드라이버가 CUDA 12.8 이상인 곳만(이미지 torch 가 cu128) — 만들기 요청의 gpu.minCudaVersion 으로 건다 */
export const RUNPOD_MIN_CUDA = '12.8';

/** CPU 파드: 종류를 하나씩 요청한다 — 싼 것부터(시간당 vCPU 가격: cpu3c < cpu5c < cpu3g < cpu5g). vCPU 는 2의 거듭제곱 */
export const RUNPOD_CPU_FLAVORS = ['cpu3c', 'cpu5c', 'cpu3g', 'cpu5g'] as const;
export const RUNPOD_CPU_VCPU = 2;

// 기본값(plan Global Constraints)
export const RUNPOD_DEFAULTS = {
  image: `baem1n/lms-runpod-cpu-lab:${RUNPOD_IMAGE_TAG}`,
  cloudType: 'SECURE' as RunpodCloud,
  diskGbCpu: 20,
  diskGbGpu: 40,
  persistence: 'none' as RunpodPersistence,
  s3Region: 'us-east-1',
  s3Prefix: 'axlab',
  volumeSizeGb: 10,
  idleMinutes: 30,
  budgetUsd: 50,
  maxPods: 50,
  maxHours: 8,
  selfStart: false,
};

// 범위(포함). CPU 디스크 상한은 RunPod 규칙(vCPU 당 10GB × 2), 볼륨 하한 10GB 도 RunPod 규칙이다. 디스크 하한은 이미지 풀린 크기(CPU 최대 5.5GB, GPU 최대 15.7GB)에 여유를 둔 값
export const RUNPOD_LIMITS = {
  diskGbCpu: [10, 20],
  diskGbGpu: [30, 500],
  volumeSizeGb: [10, 500],
  idleMinutes: [5, 480],
  budgetUsd: [1, 10000],
  maxPods: [1, 500],
  maxHours: [1, 72],
  gpuTypes: 10,
} as const;

// 준비 감시(정리기): 배포 뒤 이 시간 안에 파드 웹 서버가 준비되지 않으면(activity.ts — 10초 넘게 떨어진 두 번의 응답) 끄고 한 번 다시 연다.
// 학습 화면은 그보다 앞서(slowHint) "오래 걸리고 있어요"를 보인다. GPU 이미지는 11.9~15.7GB 라 받는 데 더 걸린다.
export const RUNPOD_READY_LIMITS = {
  notReadyMs: { cpu: 6 * 60_000, gpu: 15 * 60_000 },
  slowHintMs: { cpu: 4 * 60_000, gpu: 10 * 60_000 },
} as const;

// 예약 실습 시간(과정 설정) — 한 번: startAt·endAt 'YYYY-MM-DDTHH:mm'(KST), 매주: days(1=월 … 7=일)·start·end 'HH:mm'(KST, 같은 날 안).
// prewarm = 시작 10분 전에 교육생 모두의 파드를 미리 만든다(아니면 시작 시각에 "실습 시작"만 — 교육생이 열 때 만든다). 끝 시각에 모두 정지.
export type RunpodScheduleEntry =
  | { startAt: string; endAt: string; prewarm: boolean }
  | { days: number[]; start: string; end: string; prewarm: boolean };

export const RUNPOD_SCHEDULE_LIMITS = {
  entries: 20,
  maxWindowHours: 12,
  prewarmLeadMinutes: 10,
} as const;
