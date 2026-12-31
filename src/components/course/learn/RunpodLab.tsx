'use client';

// 실습 방식 RunPod 의 학습 화면 실습 칸(docs/design-notes.md "RunPod 실습"). 상태는 스토어(src/lib/course/actions/runpod.ts):
// 내 파드(GET …/runpod/me — 주소·준비됨, 비용 없음) → "실습 열기" → 진행 단계(만들기 → 이미지 받기·환경 구성 → 준비됨) → 파드 공개 주소 iframe(프록시 없음).
// 시작 전·꺼짐·오류·보존 없음 경고. 켜는 동안은 몇 초마다, 켜진 뒤에는 느리게 다시 확인한다(정리기가 끄면 죽은 화면 대신 안내).
import { useEffect, useState, type ReactNode } from 'react';
import { RUNPOD_TOOLS, type RunpodTool } from '@/lib/runpod';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { RP_MATERIALS_UPLOADING, RP_NOT_READY, RP_NO_PERSISTENCE_WARN, RP_REPLACING, slowHintMs } from '@/lib/course/runpod-view';

// 최상위 이동(top-navigation)만 막는다 — Jupyter·code-server 는 스크립트·같은 출처·폼·팝업·내려받기·대화상자가 필요
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';
const STARTING_POLL_MS = 3000;
const RUNNING_POLL_MS = 30_000;

// 통합 이미지: 한 파드가 Jupyter(8888)와 VS Code(8080)를 함께 띄운다 — 탭으로 오간다. 마지막으로 쓴 도구를 이 브라우저에 기억(없어도 동작)
const TOOL_KEY = 'axlp.runpod.tool';
const TOOLS = Object.keys(RUNPOD_TOOLS) as RunpodTool[];
const readTool = (): RunpodTool => {
  try {
    const v = window.localStorage.getItem(TOOL_KEY);
    return v === 'vscode' ? 'vscode' : 'jupyter';
  } catch {
    return 'jupyter';
  }
};

const STEPS = ['실습 환경 만들기', '이미지 받기 · 환경 구성', '준비됨'] as const;

function Steps({ at }: { at: number }) {
  return (
    <ol aria-label="진행 단계" style={{ display: 'flex', gap: 6, margin: '8px 0 0', padding: 0, listStyle: 'none', flexWrap: 'wrap', justifyContent: 'center' }}>
      {STEPS.map((label, i) => (
        <li key={label} aria-current={i === at ? 'step' : undefined} className={'pill' + (i < at ? ' pill-ok' : i === at ? ' pill-blue' : '')}>
          {i < at ? '✓ ' : ''}{label}
        </li>
      ))}
    </ol>
  );
}

export default function RunpodLab({ title, box }: { title: string; box: (title: string, detail: ReactNode) => ReactNode }) {
  const mine = useCourse((s) => s.rpMine);
  const load = useCourse((s) => s.rpLoadMine);
  const open = useCourse((s) => s.rpOpen);
  const stop = useCourse((s) => s.rpStopMine);
  const showToast = useCourse((s) => s.showToast);

  useEffect(() => { void load(); }, [load]);
  // 켜는 중 오래 걸림 판단용 지금 시각(다시 확인하는 주기마다 바뀐다)
  const [now, setNow] = useState(0);
  // 보고 있는 도구와, 한 번이라도 연 도구(연 iframe 은 탭을 바꿔도 지우지 않고 숨겨 둔다 — 작업 중이던 화면이 그대로)
  // (서버 렌더에는 localStorage 가 없어 'jupyter' — 이 칸은 iframe 이 아니라 안내 상자를 그리는 동안이라 화면은 같다)
  const [tool, setToolState] = useState<RunpodTool>(readTool);
  const [opened, setOpened] = useState<RunpodTool[]>(() => [readTool()]);
  const pickTool = (t: RunpodTool) => {
    setToolState(t);
    setOpened((o) => (o.includes(t) ? o : [...o, t]));
    try { window.localStorage.setItem(TOOL_KEY, t); } catch { /* 저장 안 돼도 동작 */ }
  };

  const data = mine.data;
  const pod = data?.pod ?? null;
  const ready = pod?.status === 'running' && !!pod.ready && !!pod.url;
  const starting = mine.opening || pod?.status === 'creating' || (pod?.status === 'running' && !ready);
  useEffect(() => {
    if (!data) return;
    const t = setInterval(() => { setNow(Date.now()); void load(); }, starting || pod?.status === 'stopping' ? STARTING_POLL_MS : RUNNING_POLL_MS);
    return () => clearInterval(t);
  }, [data, starting, pod?.status, load]);

  const noPersist = data?.persistence === 'none';
  const warn = noPersist && <span className="shint" role="note" style={{ margin: '4px 0 0', maxWidth: 420, textAlign: 'center' }}>{RP_NO_PERSISTENCE_WARN}</span>;

  if (ready && pod?.url) {
    const urls = pod.tools && Object.keys(pod.tools).length > 1 ? pod.tools : null;
    const shown: RunpodTool[] = urls ? opened.filter((t) => urls[t]) : [];
    return (
      <>
        {urls ? (
          <>
            <div role="tablist" aria-label="실습 도구" style={{ flex: 'none', display: 'flex', gap: 4, borderBottom: '1px solid #E6E8EC', background: '#fff', padding: '4px 8px' }}>
              {TOOLS.filter((t) => urls[t]).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tool === t} className={'btn btn-sm' + (tool === t ? ' btn-primary' : '')} style={{ minHeight: 28, fontSize: 12 }} onClick={() => pickTool(t)}>{RUNPOD_TOOLS[t].label}</button>
              ))}
            </div>
            {shown.map((t) => (
              <iframe key={t} src={urls[t]} title={title + ' · ' + RUNPOD_TOOLS[t].label} sandbox={SANDBOX} allow="clipboard-read; clipboard-write; fullscreen" hidden={tool !== t} style={{ flex: 1, width: '100%', height: '100%', border: 0, display: tool === t ? undefined : 'none' }} />
            ))}
          </>
        ) : (
          <iframe src={pod.url} title={title} sandbox={SANDBOX} allow="clipboard-read; clipboard-write; fullscreen" style={{ flex: 1, width: '100%', height: '100%', border: 0 }} />
        )}
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 8, borderTop: '1px solid #E6E8EC', background: '#fff', padding: '4px 12px', fontSize: 12 }}>
          {mine.materialsUploading && <span role="status" className="pill pill-warn">{RP_MATERIALS_UPLOADING}</span>}
          {noPersist && <span className="muted" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={RP_NO_PERSISTENCE_WARN}>작업을 보존하지 않는 과정이에요. 끄면 파일이 사라져요</span>}
          {urls && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ minHeight: 28, fontSize: 12, marginLeft: 'auto' }}
              title="Claude Code·Codex를 이 파드에 직접 설치해 내 계정으로 쓰는 명령이에요. 요금은 내 계정에서 나가요. 복사해서 VS Code 터미널에 붙여 넣으세요"
              onClick={() => void navigator.clipboard?.writeText(`curl -fsSL ${window.location.origin}/lab/ai-tools.sh | bash`).then(
                () => showToast('AI 도구 설치 명령을 복사했어요. 터미널에 붙여 넣어 실행하세요'),
                () => showToast('복사하지 못했어요. 주소창에 직접 입력하지 말고 터미널에서 curl 명령을 써 주세요'),
              )}
            >AI 도구 설치 명령 복사</button>
          )}
          <button type="button" className="btn btn-sm" style={{ minHeight: 28, fontSize: 12, marginLeft: urls ? undefined : 'auto' }} onClick={stop}>실습 끄기</button>
        </div>
      </>
    );
  }
  if (!data) {
    if (mine.status === 'error') return box('실습 환경을 불러오지 못했어요', <button type="button" className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => void load()}>다시 시도</button>);
    return box('실습 환경을 확인하는 중이에요', null);
  }
  if (starting) {
    const at = mine.opening || pod?.status === 'creating' ? 0 : 1;
    return box(
      pod?.attempt ? RP_REPLACING : at === 0 ? '실습 환경을 만드는 중이에요' : '실습 환경을 켜는 중이에요',
      <>
        <span style={{ fontSize: 13 }}>{at === 0 ? 'RunPod에서 빈 서버를 찾고 있어요' : '이미지를 받고 환경을 구성하고 있어요. 보통 1분쯤 걸려요'}</span>
        <Steps at={at} />
        {mine.materialsUploading && <span role="status" className="shint" style={{ margin: '4px 0 0' }}>{RP_MATERIALS_UPLOADING}</span>}
        {/* 오래 걸림 — 서버 시계(clockSkew)·이미지 크기(CPU 4분·GPU 10분) 기준. 서버 준비 감시가 CPU 6분·GPU 15분에 다른 자리에서 다시 연다 */}
        {at === 1 && pod && now > 0 && now + mine.clockSkew - pod.startedAt > slowHintMs(pod.image) && (
          <>
            <span role="status" className="serr" style={{ fontSize: 13, marginTop: 4 }}>평소보다 오래 걸리고 있어요. 끄고 다시 열면 다른 자리에서 열려요</span>
            <button type="button" className="btn btn-sm" onClick={stop}>실습 끄기</button>
          </>
        )}
        {warn}
      </>,
    );
  }
  if (pod?.status === 'stopping') return box('실습 환경을 끄는 중이에요', <span style={{ fontSize: 13 }}>잠시 후 다시 열 수 있어요</span>);
  if (!data.canOpen) {
    // 켜져 있다 꺼진 것(강사 모두 종료 등)이면 꺼졌다고 먼저 알린다
    if (mine.wasRunning) return box('실습이 꺼졌어요', <><span style={{ fontSize: 13 }}>강사가 실습을 종료했어요. 다시 시작하면 여기서 다시 열 수 있어요</span>{warn}</>);
    return box('강사가 아직 실습을 시작하지 않았어요', <><span style={{ fontSize: 13 }}>강사가 실습을 시작하면 여기서 열 수 있어요</span>{warn}</>);
  }
  // 서버 준비 감시가 다시 연 것까지 준비되지 않아 껐다
  const notReady = data.notice === 'not_ready';
  return box(
    notReady ? RP_NOT_READY : mine.wasRunning ? '실습이 꺼졌어요' : '실습 환경을 열 수 있어요',
    <>
      {mine.wasRunning && !notReady && <span style={{ fontSize: 13 }}>오래 쓰지 않았거나 강사가 실습을 종료했어요. 다시 열 수 있어요</span>}
      {mine.err && <span role="alert" className="serr" style={{ fontSize: 13, maxWidth: 420, textAlign: 'center' }}>{mine.err}</span>}
      <button type="button" className="btn btn-sm btn-primary" style={{ marginTop: 6 }} onClick={() => void open()}>{mine.wasRunning || notReady ? '다시 열기' : '실습 열기'}</button>
      {warn}
    </>,
  );
}
