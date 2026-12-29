// RunPod 과정의 실습 환경 파일(spec "실습 자료·pyproject 전달"): 강사가 올린 pyproject.toml(+ 선택 uv.lock) 또는
// 실습 패키지 프리셋으로 만든 최소 pyproject. 파드는 이 파일을 WS_PYPROJECT_URL·WS_UVLOCK_URL 로 받아 uv sync 한다(lms-boot-lib.sh env_setup).
//  - 올린 파일이 프리셋보다 우선. 올린 파일이 없고 프리셋이 더할 패키지가 없으면(none·base 에 직접 추가 없음) 보낼 pyproject 가 없다(null) —
//    이미지에 Jupyter·ipykernel 이 이미 있어 부팅마다 uv lock/sync 를 돌릴 까닭이 없다.
//  - 프리셋 pyproject: requires-python ">=3.12"(이미지 Python 3.12 — 고정 버전들(numpy 2.4·pandas 3.0 등)이 3.11 이상만 받아 더 낮게 열면
//    uv lock 의 범용 해석이 실패한다), dependencies = 묶음 패키지 + 직접 추가(같은 이름은 직접 추가가 이김). ipykernel 고정은 넣지 않고(이미지 것),
//    torch 도 넣지 않는다(이미지의 torch +cpu/+cu128 — 부팅 스크립트가 제약으로 고정).
//  - 올린 파일 검사(TOML 파서 없이 줄 단위로 키 경로를 따라감): 256KB 이하·UTF-8·[project] 표 있음,
//    uv 소스(tool.uv.sources — 표·인라인·점 키 모두)에 path·git 금지(파드에 그 경로가 없고 임의 저장소를 끌어온다),
//    직접 참조(`pkg @ file:…`·`git+…`) 금지, tool.uv 의 constraint-dependencies·override-dependencies 는 통째로 금지
//    (부팅 스크립트는 강사가 constraint-dependencies 를 두기만 해도 이미지 torch 고정을 넣지 않는다 — CUDA 빌드가 어긋난다).
//    uv.lock 은 pyproject 와 함께만(같은 출처여야 --frozen 이 맞다). pyproject 를 새로 올리면 이전 uv.lock 은 버린다.
//  - 버전 = 내용 sha256 앞 16자. 바뀌면 S3 키·서명 주소 버전이 바뀐다(delivery.ts — 바뀌면 S3 로 미리 올리기 시작).
//  - 권한: 저장·지우기 = 강사(감사 runpod.pyproject_saved — meta 에 크기·uv.lock 여부만), 보기 = 강사·보조강사.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { KERNEL_PACKAGE, PRESET_PACKAGES, requirementName, type PracticePreset } from '@/lib/course/practice';
import { recordAudit } from '../audit';
import { CourseError, requireCourseRole } from '../courses';
import { getDb } from '../db';
import { runpodPyproject } from '../db/schema';
import { getPractice } from '../practice';
import type { Viewer } from '../viewer';

export const PYPROJECT_MAX_BYTES = 256 * 1024;
export const PRESET_REQUIRES_PYTHON = '>=3.12';
export const PRESET_PROJECT_NAME = 'axlab-practice';

// 화면 문구(해요체)
export const PYPROJECT_TOO_LARGE = 'pyproject.toml·uv.lock 은 각각 256KB 까지 올릴 수 있어요';
export const PYPROJECT_NO_PROJECT = 'pyproject.toml 에 [project] 표가 있어야 해요';
export const PYPROJECT_LOCAL_SOURCE = 'pyproject.toml 의 uv 소스에 로컬 경로·git 은 쓸 수 없어요 (파드에서 받을 수 없어요)';
export const PYPROJECT_DIRECT_REF = '의존성에 파일·git 직접 참조(@ file:, git+)는 쓸 수 없어요';
export const PYPROJECT_CONSTRAINTS = 'pyproject.toml 에 constraint-dependencies·override-dependencies 는 쓸 수 없어요 (실습 이미지의 torch 고정이 꺼져요)';
export const PYPROJECT_BAD_TEXT = 'pyproject.toml·uv.lock 은 UTF-8 텍스트 파일이어야 해요';
export const UVLOCK_NEEDS_PYPROJECT = 'uv.lock 은 pyproject.toml 과 함께 올려 주세요';
export const UVLOCK_BAD = 'uv.lock 형식이 아니에요 (uv lock 으로 만든 파일을 올려 주세요)';

export interface PracticePyproject {
  pyproject: string;
  uvLock: string | null;
  /** 내용 지문(sha256 앞 16자) — 파드 버전·S3 키 */
  version: string;
  source: 'uploaded' | 'preset';
}

/** 화면용(내용 없이) */
export interface PyprojectInfo {
  source: 'uploaded' | 'preset' | 'none';
  version: string | null;
  hasUvLock: boolean;
  size: number;
  updatedAt: number | null;
}

const fingerprint = (pyproject: string, uvLock: string | null) =>
  createHash('sha256').update(pyproject, 'utf8').update('\0').update(uvLock ?? '', 'utf8').digest('hex');

const tomlString = (s: string) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/** 프리셋 + 직접 추가 → 프리셋 pyproject 의 dependencies(같은 이름은 직접 추가가 이김, ipykernel·torch 는 이미지 것이라 뺀다) */
export function presetDependencies(p: { preset: PracticePreset; extra: readonly string[] }): string[] {
  if (p.preset === 'none') return [];
  const skip = (r: string) => [KERNEL_PACKAGE, 'torch'].includes(requirementName(r));
  const extra = p.extra.map((x) => x.trim()).filter((x) => x && !skip(x));
  const override = new Set(extra.map(requirementName));
  const out = PRESET_PACKAGES[p.preset].filter((r) => !skip(r) && !override.has(requirementName(r)));
  for (const r of extra) if (!out.includes(r)) out.push(r);
  return out;
}

/** 최소 pyproject(더할 패키지가 없으면 null) */
export function presetPyproject(p: { preset: PracticePreset; extra: readonly string[] }): string | null {
  const deps = presetDependencies(p);
  if (!deps.length) return null;
  return [
    '# AXLAB 실습 패키지 프리셋으로 만든 파일 — Jupyter·ipykernel·torch 는 실습 이미지에 든 버전을 써요',
    '[project]',
    `name = ${tomlString(PRESET_PROJECT_NAME)}`,
    'version = "0.0.0"',
    `requires-python = ${tomlString(PRESET_REQUIRES_PYTHON)}`,
    'dependencies = [',
    ...deps.map((d) => `  ${tomlString(d)},`),
    ']',
    '',
  ].join('\n');
}

const stored = (courseId: string) => getDb().select().from(runpodPyproject).where(eq(runpodPyproject.courseId, courseId)).get();

/** 파드에 보낼 실습 환경 파일(권한 확인 없음 — 서버 안에서). 올린 파일 → 프리셋 → null */
export function practicePyproject(courseId: string): PracticePyproject | null {
  const r = stored(courseId);
  if (r) return { pyproject: r.pyproject, uvLock: r.uvLock, version: r.sha256.slice(0, 16), source: 'uploaded' };
  const text = presetPyproject(getPractice(courseId));
  return text ? { pyproject: text, uvLock: null, version: fingerprint(text, null).slice(0, 16), source: 'preset' } : null;
}

/** 화면용 — 강사·보조강사 */
export function getPyprojectInfo(viewer: Viewer, courseId: string): PyprojectInfo {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  const r = stored(courseId);
  const p = practicePyproject(courseId);
  return {
    source: p?.source ?? 'none',
    version: p?.version ?? null,
    hasUvLock: !!p?.uvLock,
    size: p ? Buffer.byteLength(p.pyproject, 'utf8') : 0,
    updatedAt: r?.updatedAt ?? null,
  };
}

// ── 검사 ───────────────────────────────────────────────────────────────────

function cleanTextFile(v: unknown): string {
  if (typeof v !== 'string') throw new CourseError(400, PYPROJECT_BAD_TEXT);
  if (Buffer.byteLength(v, 'utf8') > PYPROJECT_MAX_BYTES) throw new CourseError(400, PYPROJECT_TOO_LARGE);
  // 깨진 UTF-8(대체 문자)·NUL·제어 문자(탭·줄바꿈 빼고) → 텍스트 아님
  if (/[�\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(v)) throw new CourseError(400, PYPROJECT_BAD_TEXT);
  return v.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

// 따옴표 안 문자열을 지운 꼴(괄호 세기·키 찾기용)
const stripStrings = (line: string) => line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
const normKey = (k: string) => k.split('.').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean).join('.');

/**
 * 줄마다 "키 경로 = 값" 을 꺼낸다(주석·여러 줄 배열의 이어지는 줄은 앞 키에 붙인다). 표 머리글 `[a.b]`·`[[a.b]]` 이 앞 경로가 된다.
 * 여러 줄 문자열(""" … """)은 다루지 않는다 — 그 안의 내용은 그냥 값 줄로 보일 뿐이라 거짓 거부는 있어도 놓치지는 않는다.
 */
function entries(text: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  let header = '';
  let depth = 0;
  for (const raw of text.split('\n')) {
    const line = stripStrings(raw).replace(/#.*$/, '').trim() === '' ? '' : raw.trim();
    if (!line || line.startsWith('#')) continue;
    const bare = stripStrings(line).replace(/#.*$/, '');
    if (depth > 0) {
      out[out.length - 1].value += '\n' + line;
      depth += (bare.match(/[[{]/g)?.length ?? 0) - (bare.match(/[\]}]/g)?.length ?? 0);
      continue;
    }
    const h = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*$/.exec(bare.trim());
    if (h) {
      header = normKey(h[1]);
      continue;
    }
    const eq = bare.indexOf('=');
    if (eq < 0) continue;
    const key = normKey(line.slice(0, line.indexOf('=')));
    out.push({ key: header ? `${header}.${key}` : key, value: line.slice(line.indexOf('=') + 1) });
    const rest = bare.slice(eq + 1);
    depth = Math.max(0, (rest.match(/[[{]/g)?.length ?? 0) - (rest.match(/[\]}]/g)?.length ?? 0));
  }
  return out;
}

/** 올린 pyproject 검사(통과하면 정리된 텍스트) */
export function validatePyproject(v: unknown): string {
  const text = cleanTextFile(v);
  const es = entries(text);
  const hasProject = text.split('\n').some((l) => /^\s*\[\s*project\s*\]\s*(?:#.*)?$/.test(l)) || es.some((e) => e.key.startsWith('project.'));
  if (!hasProject) throw new CourseError(400, PYPROJECT_NO_PROJECT);
  for (const { key, value } of es) {
    const segs = key.split('.');
    // tool.uv.constraint-dependencies · tool.uv.override-dependencies (어느 꼴로 적었든) — 그리고 tool.uv 인라인 표 안의 같은 키
    if (key.startsWith('tool.uv') && (/(^|\.)(constraint|override)-dependencies$/.test(key) || /(constraint|override)-dependencies\s*=/.test(stripStrings(value))))
      throw new CourseError(400, PYPROJECT_CONSTRAINTS);
    if (key === 'tool' && /(constraint|override)-dependencies\s*=/.test(stripStrings(value))) throw new CourseError(400, PYPROJECT_CONSTRAINTS);
    // uv 소스: tool.uv.sources(.이름(.path|.git)) 키, 값 안의 path=·git=, tool.uv / tool 인라인 표 안의 sources
    const inSources = key.startsWith('tool.uv.sources');
    const bareValue = stripStrings(value);
    if (inSources && (['path', 'git'].includes(segs[segs.length - 1]) || /\b(path|git)\s*=/.test(bareValue))) throw new CourseError(400, PYPROJECT_LOCAL_SOURCE);
    if ((key === 'tool.uv' || key === 'tool') && /sources[\s\S]*\b(path|git)\s*=/.test(bareValue)) throw new CourseError(400, PYPROJECT_LOCAL_SOURCE);
  }
  // 의존성 직접 참조: "pkg @ file:///…", "pkg @ git+https://…", "pkg @ ./x", "git+…"
  if (/["'][^"'\n]*@\s*(?:file:|git\+|\.{1,2}\/|\/)/i.test(text) || /["']\s*git\+/i.test(text)) throw new CourseError(400, PYPROJECT_DIRECT_REF);
  return text;
}

export function validateUvLock(v: unknown): string {
  const text = cleanTextFile(v);
  if (!/^version\s*=\s*\d+\s*$/m.test(text) || !/^\[\[package\]\]\s*$/m.test(text)) throw new CourseError(400, UVLOCK_BAD);
  return text;
}

// ── 저장·지우기(강사) ─────────────────────────────────────────────────────────

// 바뀐 파일을 S3 보존 과정이면 미리 올린다(delivery.ts 가 이 파일을 import 하므로 늦게 부른다)
const kick = (courseId: string) => void import('./delivery').then((d) => d.kickDeliveryUpload(courseId)).catch(() => {});

export function savePracticePyproject(viewer: Viewer, courseId: string, input: { pyproject?: unknown; uvLock?: unknown }, opts: { ip?: string } = {}): PyprojectInfo {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (!input || typeof input !== 'object') throw new CourseError(400, 'Invalid body');
  if (input.pyproject === undefined || input.pyproject === null || input.pyproject === '') {
    if (input.uvLock !== undefined && input.uvLock !== null && input.uvLock !== '') throw new CourseError(400, UVLOCK_NEEDS_PYPROJECT);
    throw new CourseError(400, PYPROJECT_NO_PROJECT);
  }
  const pyproject = validatePyproject(input.pyproject);
  const uvLock = input.uvLock === undefined || input.uvLock === null || input.uvLock === '' ? null : validateUvLock(input.uvLock);
  const sha256 = fingerprint(pyproject, uvLock);
  const prev = stored(courseId);
  if (prev?.sha256 === sha256) return getPyprojectInfo(viewer, courseId);
  const values = { courseId, pyproject, uvLock, sha256, updatedBy: viewer.userId, updatedAt: Date.now() };
  getDb().insert(runpodPyproject).values(values).onConflictDoUpdate({ target: runpodPyproject.courseId, set: values }).run();
  recordAudit({
    actor: viewer, ip: opts.ip, courseId, action: 'runpod.pyproject_saved', targetType: 'course', targetId: courseId,
    summary: 'RunPod 실습 환경 파일(pyproject.toml)을 올렸어요',
    meta: { bytes: Buffer.byteLength(pyproject, 'utf8'), uvLock: !!uvLock },
  });
  kick(courseId);
  return getPyprojectInfo(viewer, courseId);
}

/** 올린 파일 지우기 — 다시 프리셋으로. 없으면 아무것도 안 함 */
export function clearPracticePyproject(viewer: Viewer, courseId: string, opts: { ip?: string } = {}): PyprojectInfo {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (stored(courseId)) {
    getDb().delete(runpodPyproject).where(eq(runpodPyproject.courseId, courseId)).run();
    recordAudit({
      actor: viewer, ip: opts.ip, courseId, action: 'runpod.pyproject_saved', targetType: 'course', targetId: courseId,
      summary: 'RunPod 실습 환경 파일을 지웠어요 (실습 패키지 프리셋으로 돌아가요)', meta: { cleared: true },
    });
    kick(courseId);
  }
  return getPyprojectInfo(viewer, courseId);
}
