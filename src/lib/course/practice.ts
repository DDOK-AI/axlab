// 실습 패키지(spec F5) — 서버(src/server/practice.ts)와 과정 설정 화면이 함께 쓰는 묶음 표·요구사항 검사. 서버 의존 없음.
// 고정 버전은 plan Global Constraints(2026-10-18 기준 PyPI, Python 3.11 해석) — 바꾸면 그 문서와 함께.

export const PRACTICE_PRESETS = ['base', 'data', 'ml', 'web', 'none'] as const;
export type PracticePreset = (typeof PRACTICE_PRESETS)[number];

/** 모든 묶음(none 제외)에 들어가는 커널 패키지 */
export const IPYKERNEL_PIN = 'ipykernel==7.4.0';

/** 묶음마다 ipykernel 에 더해 설치하는 패키지(정확한 버전 고정) */
export const PRESET_PACKAGES: Record<PracticePreset, readonly string[]> = {
  base: [],
  data: ['pandas==3.0.6', 'numpy==2.4.6', 'matplotlib==3.11.2', 'seaborn==0.13.2'],
  ml: ['scikit-learn==1.9.1', 'pandas==3.0.6', 'numpy==2.4.6', 'matplotlib==3.11.2'],
  web: ['requests==2.34.2', 'beautifulsoup4==4.15.0'],
  none: [],
};

/** 직접 추가 최대 줄 수 · 한 줄 최대 길이 */
export const PRACTICE_EXTRA_MAX = 50;
export const REQUIREMENT_MAX_LEN = 200;

export const isPracticePreset = (v: unknown): v is PracticePreset => typeof v === 'string' && (PRACTICE_PRESETS as readonly string[]).includes(v);

// PEP 508 의 이름·extras·버전 지정자만. URL(`pkg @ https://…`, `git+…`)·로컬 경로(`./pkg`)·옵션 줄(`-e`, `--index-url`)·환경 표식(`; …`)은 받지 않는다.
const NAME = '[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?';
const EXTRAS = `\\[\\s*${NAME}(?:\\s*,\\s*${NAME})*\\s*\\]`;
const SPEC = '(?:~=|===|==|!=|<=|>=|<|>)\\s*[A-Za-z0-9][A-Za-z0-9.*+!_-]*';
const REQUIREMENT_RE = new RegExp(`^(${NAME})\\s*(${EXTRAS})?\\s*(${SPEC}(?:\\s*,\\s*${SPEC})*)?$`);

// 이름 모양이어도 압축·휠 파일 이름이면 uv/pip 가 로컬 파일 경로로 읽는다(foo.tar.gz, x.zip, foo-1.0-py3-none-any.whl)
const ARCHIVE_RE = /\.(whl|zip|tar|tgz|tbz2?|txz|tar\.(gz|bz2|xz))$/i;

/** 커널 패키지는 묶음의 고정 버전(IPYKERNEL_PIN)만 — 직접 추가로 바꿀 수 없다(커널 등록이 이 버전에 기댄다) */
export const KERNEL_PACKAGE = 'ipykernel';

/** 받을 수 있는 요구사항이면 앞뒤 공백을 뺀 줄, 아니면 null */
export function validateRequirement(line: string): string | null {
  if (typeof line !== 'string') return null;
  const s = line.trim();
  if (!s || s.length > REQUIREMENT_MAX_LEN) return null;
  const m = REQUIREMENT_RE.exec(s);
  if (!m || ARCHIVE_RE.test(m[1]) || requirementName(m[1]) === KERNEL_PACKAGE) return null;
  return s;
}

/** 직접 추가 한 줄을 받을 수 없는 까닭(화면·서버 문구용). 받을 수 있으면 null */
export function requirementProblem(line: string): 'kernel' | 'format' | null {
  if (validateRequirement(line)) return null;
  const m = REQUIREMENT_RE.exec(line.trim());
  return m && requirementName(m[1]) === KERNEL_PACKAGE ? 'kernel' : 'format';
}

/** PEP 503 정규화 이름(같은 패키지인지 비교용) */
export function requirementName(req: string): string {
  const m = /^[A-Za-z0-9._-]+/.exec(req.trim());
  return (m ? m[0] : req).toLowerCase().replace(/[-_.]+/g, '-');
}

/** 묶음 + 직접 추가 → client 가 설치할 최종 목록. none 은 설치 안 함(빈 목록). 직접 추가가 묶음의 같은 패키지를 대신한다(ipykernel 은 빼고 — 늘 고정 버전). */
export function resolvePackages(p: { preset: PracticePreset; extra: readonly string[] }): string[] {
  if (p.preset === 'none') return [];
  const extra = p.extra.map((x) => x.trim()).filter((x) => x && requirementName(x) !== KERNEL_PACKAGE);
  const override = new Set(extra.map(requirementName));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of [IPYKERNEL_PIN, ...PRESET_PACKAGES[p.preset]]) {
    const n = requirementName(r);
    if (override.has(n) || seen.has(n)) continue;
    seen.add(n);
    out.push(r);
  }
  for (const r of extra) {
    if (out.includes(r)) continue;
    out.push(r);
  }
  return out;
}

/** 화면 표기: 'pandas 3.0.6 · numpy 2.4.6 …' (ipykernel 포함) */
export function presetLabel(preset: PracticePreset): string {
  if (preset === 'none') return '설치 안 함';
  return [IPYKERNEL_PIN, ...PRESET_PACKAGES[preset]].map((r) => r.replace('==', ' ')).join(' · ');
}
