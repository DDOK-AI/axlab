#!/usr/bin/env node
// 공개(GitHub) 배포용 깨끗한 트리 만들기 — 의존성 없음(Node 22+, git).
//
//   node scripts/export-public.mjs <대상 폴더> [--ref <커밋>] [--repo <레포 폴더>]
//   pnpm export:public <대상 폴더>
//
// 1. <ref>(기본 HEAD)의 커밋된 파일 목록(git ls-tree — 작업 폴더의 고치다 만 파일은 담지 않는다)
// 2. `.publicignore`(gitignore 모양)에 걸리는 경로를 뺀다
// 3. 텍스트 파일 안의 내부 구간을 지운다 — 한 줄짜리 표시 사이(표시 줄 포함):
//      <!-- axlab-internal:begin -->  …  <!-- axlab-internal:end -->      (Markdown·HTML)
//      # axlab-internal:begin  …  # axlab-internal:end                   (YAML·셸·Dockerfile·.env)
//      // axlab-internal:begin  …  // axlab-internal:end                 (JS·TS)
// 4. 유출 검사(사내 주소·호스트 이름·홈 경로·토큰 모양…) — 하나라도 걸리면 아무것도 쓰지 않고 종료 코드 1.
//    의도한 예외는 `.publicleak-allow`(줄마다 `<경로 glob> <규칙 id>`).
// 5. 깨끗하면 대상 폴더(없거나 비어 있어야 함)에 쓴다. 공개 저장소는 이 폴더에서 새 기록으로 `git init` 한다.
//
// 찾은 값은 출력할 때 가린다(토큰 모양은 앞 4글자만).

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 유출 규칙 ────────────────────────────────────────────────────────────────
// 이 파일 자체가 검사에 걸리지 않게 글자 그대로의 값이 아니라 정규식 모양으로만 적는다.
export const LEAK_RULES = [
  { id: 'private-ip-10.10', re: /\b10\.10\.\d{1,3}\.\d{1,3}\b/g, why: '사내망 주소(10.10.x.x)' },
  { id: 'internal-gitlab', re: /gitlab\.ddok\.ai/gi, why: '사내 GitLab 호스트' },
  { id: 'internal-registry', re: /registry\.ddok\.ai/gi, why: '사내 레지스트리 호스트' },
  { id: 'internal-host', re: /5600[Xx]/g, why: '사내 서버 이름' },
  { id: 'internal-router', re: /RB500[9]/g, why: '사내 라우터 이름' },
  { id: 'home-path', re: /\/Users\/baem1n/g, why: '개발 PC 홈 경로' },
  { id: 'personal-email', re: /baem1n[@]/g, why: '개인 이메일' },
  { id: 'internal-account', re: /ddokai[@]/g, why: '사내 서버 계정' },
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, why: '개인 키(PEM)' },
  { id: 'token-gitlab', re: /\bglpat-[A-Za-z0-9_-]{20,}/g, why: 'GitLab 토큰 모양', secret: true },
  { id: 'token-pypi', re: /\bpypi-[A-Za-z0-9_-]{40,}/g, why: 'PyPI 토큰 모양', secret: true },
  { id: 'token-github', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g, why: 'GitHub 토큰 모양', secret: true },
  { id: 'token-openrouter', re: /\bsk-or-[A-Za-z0-9_-]{20,}/g, why: 'OpenRouter 키 모양', secret: true },
  { id: 'token-anthropic', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, why: 'Anthropic 키 모양', secret: true },
  { id: 'token-runpod', re: /\brpa_[A-Za-z0-9]{30,}/g, why: 'RunPod 키 모양', secret: true },
  { id: 'token-aws', re: /\bAKIA[0-9A-Z]{16}\b/g, why: 'AWS 액세스 키 모양', secret: true },
];
// 파일 이름 규칙(내용과 별개)
export const PATH_RULES = [{ id: 'pem-file', re: /\.(pem|key|p12|pfx)$/i, why: '인증서·키 파일' }];

const BEGIN = /^\s*(?:<!--|#|\/\/)\s*axlab-internal:begin\s*(?:-->)?\s*$/;
const END = /^\s*(?:<!--|#|\/\/)\s*axlab-internal:end\s*(?:-->)?\s*$/;

// ── gitignore 모양 패턴 ──────────────────────────────────────────────────────
// 지원: 주석 `#`, 빈 줄, 부정 `!`, 맨 앞 `/`(루트 고정), 끝 `/`(폴더만), `*`·`?`·`**`·`[…]`.
// 슬래시가 없는(끝 `/` 제외) 패턴은 어느 깊이의 이름에도 맞는다. 경로나 그 상위 폴더 중 하나가 맞으면 맞은 것이고,
// 마지막으로 맞은 규칙이 이긴다(git 과 달리 빠진 폴더 안의 파일도 `!` 로 다시 넣을 수 있다).
export function parsePatterns(text) {
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.replace(/\/+$/, '');
    }
    const anchored = line.includes('/');
    line = line.replace(/^\//, '');
    if (!line) continue;
    rules.push({ negate, dirOnly, re: new RegExp('^' + (anchored ? '' : '(?:.*/)?') + globToRegex(line) + '$'), src: raw.trim() });
  }
  return rules;
}

function globToRegex(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const before = i === 0 || glob[i - 1] === '/';
        const after = glob[i + 2] === '/' || i + 2 === glob.length;
        if (before && after) {
          if (glob[i + 2] === '/') {
            out += '(?:.*/)?';
            i += 2;
          } else {
            out += '.*';
            i += 1;
          }
          continue;
        }
      }
      out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close === -1) out += '\\[';
      else {
        let cls = glob.slice(i + 1, close).replace(/\\/g, '\\\\');
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        out += '[' + cls + ']';
        i = close;
      }
    } else out += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return out;
}

export function isIgnored(path, rules) {
  const parts = path.split('/');
  const candidates = []; // [경로, 폴더인가]
  for (let i = 1; i < parts.length; i++) candidates.push([parts.slice(0, i).join('/'), true]);
  candidates.push([path, false]);
  let ignored = false;
  for (const r of rules) {
    if (candidates.some(([p, isDir]) => (!r.dirOnly || isDir) && r.re.test(p))) ignored = !r.negate;
  }
  return ignored;
}

// ── 내부 구간 지우기 ─────────────────────────────────────────────────────────
export function stripInternal(text, path = '?') {
  if (!text.includes('axlab-internal:')) return { text, sections: 0 };
  const lines = text.split('\n');
  const out = [];
  let inside = 0;
  let sections = 0;
  lines.forEach((line, i) => {
    if (BEGIN.test(line)) {
      if (inside) throw new Error(`${path}:${i + 1}: axlab-internal:begin 이 겹쳤어요`);
      inside = i + 1;
      sections++;
      return;
    }
    if (END.test(line)) {
      if (!inside) throw new Error(`${path}:${i + 1}: 짝 없는 axlab-internal:end`);
      inside = 0;
      return;
    }
    if (!inside) out.push(line);
  });
  if (inside) throw new Error(`${path}:${inside}: axlab-internal:begin 이 닫히지 않았어요`);
  return { text: out.join('\n'), sections };
}

// ── 유출 검사 ────────────────────────────────────────────────────────────────
export function parseAllow(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [glob, rule] = line.split(/\s+/);
    if (!glob || !rule) throw new Error(`.publicleak-allow: "<경로 glob> <규칙 id>" 모양이 아니에요 — ${raw.trim()}`);
    const known = [...LEAK_RULES, ...PATH_RULES].some((r) => r.id === rule);
    if (!known) throw new Error(`.publicleak-allow: 모르는 규칙 id "${rule}"`);
    const [compiled] = parsePatterns(glob);
    out.push({ glob, rule, re: compiled.re, used: false });
  }
  return out;
}

function mask(value, secret) {
  return secret ? value.slice(0, 4) + '…(가림)' : value.length > 60 ? value.slice(0, 57) + '…' : value;
}

export function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export function scanLeaks(files, allow = []) {
  const leaks = [];
  const allowed = (path, rule) => {
    const hit = allow.find((a) => a.rule === rule && a.re.test(path));
    if (hit) hit.used = true;
    return Boolean(hit);
  };
  for (const f of files) {
    for (const r of PATH_RULES) if (r.re.test(f.path) && !allowed(f.path, r.id)) leaks.push({ path: f.path, line: 0, rule: r.id, why: r.why, match: f.path });
    if (f.symlink || isBinary(f.data)) continue;
    const text = f.data.toString('utf8');
    const lines = text.split('\n');
    for (const r of LEAK_RULES) {
      r.re.lastIndex = 0;
      if (!r.re.test(text)) continue;
      if (allowed(f.path, r.id)) continue;
      lines.forEach((line, i) => {
        r.re.lastIndex = 0;
        let m;
        while ((m = r.re.exec(line))) leaks.push({ path: f.path, line: i + 1, rule: r.id, why: r.why, match: mask(m[0], r.secret) });
      });
    }
  }
  return leaks;
}

// ── git 읽기 ─────────────────────────────────────────────────────────────────
function git(repo, args, opts = {}) {
  return execFileSync('git', ['-C', repo, ...args], { maxBuffer: 1 << 30, ...opts });
}

export function readTree(repo, ref) {
  const out = git(repo, ['ls-tree', '-r', '-z', '--full-tree', ref]).toString('utf8');
  const entries = [];
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    const [mode, type, sha] = rec.slice(0, tab).split(' ');
    entries.push({ mode, type, sha, path: rec.slice(tab + 1) });
  }
  const blobs = entries.filter((e) => e.type === 'blob');
  if (blobs.length) {
    // cat-file --batch 한 번으로 모든 내용을 읽는다: "<sha> blob <크기>\n<내용>\n"
    const res = spawnSync('git', ['-C', repo, 'cat-file', '--batch'], { input: blobs.map((b) => b.sha).join('\n') + '\n', maxBuffer: 1 << 30 });
    if (res.status !== 0) throw new Error('git cat-file 실패: ' + res.stderr.toString());
    let pos = 0;
    const buf = res.stdout;
    for (const b of blobs) {
      const nl = buf.indexOf(0x0a, pos);
      const size = Number(buf.subarray(pos, nl).toString().split(' ')[2]);
      b.data = buf.subarray(nl + 1, nl + 1 + size);
      pos = nl + 1 + size + 1;
    }
  }
  return entries;
}

// ── 내보내기 ─────────────────────────────────────────────────────────────────
export function buildExport({ repo, ref = 'HEAD' }) {
  const root = realish(git(repo, ['rev-parse', '--show-toplevel']).toString().trim());
  const commit = git(root, ['rev-parse', '--verify', `${ref}^{commit}`]).toString().trim();
  const entries = readTree(root, commit);
  const read = (name) => {
    const e = entries.find((x) => x.path === name && x.type === 'blob');
    return e ? e.data.toString('utf8') : '';
  };
  // 규칙 파일도 같은 커밋에서 읽는다(작업 폴더와 무관하게 재현)
  const rules = parsePatterns(read('.publicignore'));
  const allow = parseAllow(read('.publicleak-allow'));
  const files = [];
  const excluded = [];
  const skipped = [];
  let sections = 0;
  for (const e of entries) {
    if (e.type !== 'blob') {
      skipped.push(`${e.path} (${e.type})`);
      continue;
    }
    if (isIgnored(e.path, rules)) {
      excluded.push(e.path);
      continue;
    }
    const symlink = e.mode === '120000';
    let data = e.data;
    if (!symlink && !isBinary(data)) {
      const s = stripInternal(data.toString('utf8'), e.path);
      if (s.sections) {
        sections += s.sections;
        data = Buffer.from(s.text, 'utf8');
      }
    }
    files.push({ path: e.path, data, symlink, exec: e.mode === '100755' });
  }
  const leaks = scanLeaks(files, allow);
  return { root, commit, files, excluded, skipped, sections, leaks, unusedAllow: allow.filter((a) => !a.used) };
}

export function writeExport(target, files) {
  if (existsSync(target) && readdirSync(target).length) throw new Error(`대상 폴더가 비어 있지 않아요: ${target} — 지우거나 새 폴더를 주세요`);
  for (const f of files) {
    const dest = join(target, ...f.path.split('/'));
    if (!resolve(dest).startsWith(resolve(target) + sep)) throw new Error(`대상 밖 경로: ${f.path}`);
    mkdirSync(dirname(dest), { recursive: true });
    if (f.symlink) symlinkSync(f.data.toString('utf8'), dest);
    else {
      writeFileSync(dest, f.data);
      if (f.exec) chmodSync(dest, 0o755);
    }
  }
}

// 아직 없는 경로도 실제 경로로(macOS /var → /private/var 같은 링크를 풀어 레포와 비교)
function realish(p) {
  const abs = resolve(p);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(realish(parent), basename(abs));
}

function parseArgs(argv) {
  const opts = { ref: 'HEAD', repo: process.cwd(), target: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ref') opts.ref = argv[++i];
    else if (a === '--repo') opts.repo = argv[++i];
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a.startsWith('-')) throw new Error(`모르는 옵션: ${a}`);
    else if (!opts.target) opts.target = a;
    else throw new Error(`대상 폴더는 하나만: ${a}`);
  }
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(String(e.message));
    return 2;
  }
  if (opts.help || !opts.target) {
    console.error('사용법: node scripts/export-public.mjs <대상 폴더> [--ref <커밋>] [--repo <레포 폴더>]');
    return opts.help ? 0 : 2;
  }
  let res;
  try {
    res = buildExport({ repo: resolve(opts.repo), ref: opts.ref });
  } catch (e) {
    console.error(`[오류] ${e.message}`);
    return 1;
  }
  const target = realish(opts.target);
  if (target === res.root || res.root.startsWith(target + sep) || target.startsWith(res.root + sep)) {
    console.error(`[오류] 대상 폴더는 레포 바깥이어야 해요: ${target}`);
    return 2;
  }
  console.log(`커밋 ${res.commit.slice(0, 12)} — 담을 파일 ${res.files.length}, 뺀 파일 ${res.excluded.length}, 지운 내부 구간 ${res.sections}`);
  for (const s of res.skipped) console.log(`  건너뜀: ${s}`);
  for (const a of res.unusedAllow) console.log(`  [알림] 쓰이지 않는 예외: ${a.glob} ${a.rule}`);
  if (res.leaks.length) {
    console.error(`[오류] 유출 의심 ${res.leaks.length}건 — 아무것도 쓰지 않았어요. 파일을 .publicignore 로 빼거나 문서에서 지우거나(내부 구간 표시), 의도한 것이면 .publicleak-allow 에 적으세요.`);
    for (const l of res.leaks) console.error(`  ${l.path}${l.line ? ':' + l.line : ''}  [${l.rule}] ${l.why}: ${l.match}`);
    return 1;
  }
  try {
    writeExport(target, res.files);
  } catch (e) {
    console.error(`[오류] ${e.message}`);
    return 1;
  }
  console.log(`깨끗함 — ${target} 에 썼어요. 공개 저장소는 이 폴더에서 새 기록으로: git init && git add -A && git commit`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
