// THIRD_PARTY_NOTICES.md 만들기·확인.
//
//   node scripts/third-party-notices.mjs          만들기(+ cli/python·cli/python-server·cli/npm 사본)
//   node scripts/third-party-notices.mjs --check  지금 lock 과 맞는지 확인(네트워크 없음) — 어긋나면 종료 코드 1
//
// 무엇을 담나
// - npm: 배포 트리 — `pnpm licenses list --prod --json`(설치된 node_modules 기준) 중 scripts/prod-tree.mjs prodReachable 에 드는 것만.
//   규칙: dependencies 에서 시작해 dependencies·optionalDependencies(설치된 것)·필수 peer 를 따라가고 **선택 peer 는 따라가지 않는다**
//   (pnpm 이 lock 에 풀린 선택 peer — next → @playwright/test, better-auth → vitest·drizzle-kit — 을 --prod 에도 깔지만 앱은 읽지 않는다).
//   Docker 이미지는 같은 규칙으로 지운 트리를 담는다(deploy/Dockerfile prod-deps: `pnpm prune --prod` + `prod-tree.mjs --prune`) — 이 목록 = 이미지의
//   node_modules. 서버 번들(wheel)은 Next standalone 추적 + esbuild 로 이보다 적게 담는다(상한).
//   OS·CPU 전용 바이너리 패키지(@esbuild/*, @img/sharp-* 등)는 설치한 PC 마다 다르므로 "<계열>-*" 한 줄로 묶는다.
// - Python: `axlab[client]`·`axlab[server]` 가 설치하는 것 — cli/python/uv.lock 의 고정 버전(uv export). 라이선스 정보·원문은
//   그 버전 wheel 의 METADATA·라이선스 파일에서(만들 때만 uv 캐시/PyPI 에서 받는다 — 확인 모드는 받지 않는다).
// - 앱이 담는 글꼴·자산: IBM Plex(OFL), pdf.js 가 딸린 글꼴·wasm·cmap.
// - 원문: 패키지가 담은 LICENSE·NOTICE·COPYING 파일 전부(같은 문구는 한 번만).
// - 검토 표시: copyleft(GPL·LGPL·AGPL·MPL·EPL·CDDL·EUPL·CC-BY-SA)·알 수 없음·그 밖 주의(CC-BY·Python-2.0·OFL 등).
//
// 확인 모드는 파일 맨 위 목록(axlab-third-party-manifest)을 지금 lock 에서 다시 뽑은 목록과 비교한다.
// 의존성을 바꾸면(pnpm install / uv lock) 다시 만들어 함께 커밋한다(pnpm test·pytest 가 확인).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prodReachable } from './prod-tree.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = 'THIRD_PARTY_NOTICES.md';
// 루트 정본을 담아 가는 곳(wheel license-files·npm 패키지)
export const COPIES = {
  'cli/python': ['LICENSE', 'NOTICE', OUT],
  'cli/python-server': ['LICENSE', 'NOTICE', OUT],
  'cli/npm': ['LICENSE', 'NOTICE'],
};
const MANIFEST_RE = /<!-- axlab-third-party-manifest\n([\s\S]*?)\n-->/;

// ── 분류 ──────────────────────────────────────────────────────────────────

const COPYLEFT = /\b(A?GPL|LGPL|MPL|EPL|CDDL|EUPL|OSL|CC-BY-SA|SSPL)\b/i;
const ATTENTION = /\b(CC-BY|Python-2\.0|PSF|OFL|Unicode|BlueOak|WTFPL|Artistic|Zlib|CC0|Unlicense|BSL)\b/i;

export function classify(license) {
  if (!license || /^(UNKNOWN|UNLICENSED|SEE LICENSE|Custom|알 수 없음)/i.test(license)) return 'unknown';
  if (COPYLEFT.test(license)) return 'copyleft';
  if (ATTENTION.test(license)) return 'attention';
  return 'permissive';
}

// 의무 메모(보고서·검토 표) — 라이선스 문자열의 일부로 찾는다
const OBLIGATIONS = [
  [/LGPL/i, 'LGPL: 라이브러리를 바꿔 끼울 수 있게(동적 링크 유지) + 원문·소스 제공 방법 안내. 고치면 고친 소스 공개'],
  [/AGPL/i, 'AGPL: 네트워크로 제공하면 고친 소스 공개 — 쓰지 말 것'],
  [/(^|[^L])GPL/i, 'GPL: 함께 배포하면 전체가 GPL 조건 — 번들에 넣지 말 것'],
  [/MPL/i, 'MPL-2.0: 파일 단위 copyleft — 그 파일을 고치면 고친 파일 공개, 원문 고지. 고치지 않고 쓰면 고지만'],
  [/EPL|CDDL|EUPL/i, '파일·모듈 단위 copyleft — 고치지 않으면 고지만'],
  [/CC-BY-4/i, 'CC-BY-4.0: 저작자 표시(데이터 — caniuse-lite 등). 원문·출처 고지로 충족'],
  [/Python-2\.0|PSF/i, 'Python-2.0(PSF 계열): 허용형 — 저작권 고지·원문 유지'],
  [/OFL/i, 'OFL-1.1: 글꼴 단독 판매 금지·예약 글꼴 이름 — 원문 동봉'],
  [/CC0|Unlicense/i, '권리 포기 — 의무 없음'],
];
export const obligationOf = (license) => OBLIGATIONS.find(([re]) => re.test(license ?? ''))?.[1] ?? '';

// ── 공통 ──────────────────────────────────────────────────────────────────

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|authors?)([._-].*)?$/i;
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const clean = (s) => s.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();

function licenseFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f) && !/\.(js|mjs|cjs|ts|py|json|html)$/i.test(f))
    .filter((f) => statSync(join(dir, f)).isFile())
    .sort()
    .map((f) => ({ file: f, text: clean(readFileSync(join(dir, f), 'utf8')) }))
    .filter((t) => t.text.length > 0);
}

// OS·CPU 전용 패키지 이름 → 계열 이름(@esbuild/darwin-arm64 → @esbuild/*, lightningcss-darwin-arm64 → lightningcss-*)
const PLATFORM_TOKEN = /^(darwin|linux|linuxmusl|win32|windows|freebsd|openbsd|netbsd|sunos|aix|android|openharmony|wasm32|wasi|universal|x64|arm64|ia32|arm|ppc64|s390x|riscv64|loong64|mips64el)$/;
export function platformFamily(name) {
  const slash = name.lastIndexOf('/');
  const scope = slash >= 0 ? name.slice(0, slash + 1) : '';
  const parts = name.slice(slash + 1).split('-');
  const i = parts.findIndex((p) => PLATFORM_TOKEN.test(p));
  if (i <= 0) return `${scope}*`;
  return `${scope}${parts.slice(0, i).join('-')}-*`;
}

// ── npm ───────────────────────────────────────────────────────────────────

function pnpmLicenses() {
  const out = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out);
}

/** 설치된 prod 의존성 중 배포 트리(prodReachable)에 드는 것 → [{key, name, version, license, url, dir, platform}] (key 는 비교용 `이름@버전`, 플랫폼 패키지는 계열) */
export function collectNpm() {
  const byKey = new Map();
  const ships = prodReachable(ROOT);
  for (const [license, list] of Object.entries(pnpmLicenses())) {
    for (const p of list) {
      p.versions.forEach((version, i) => {
        const dir = p.paths[i] ?? p.paths[0];
        let real = '';
        try {
          real = realpathSync(dir);
        } catch {
          // 설치돼 있지 않음
        }
        if (!ships.has(real)) return; // 선택 peer 로만 닿음 — 배포되지 않는다
        let pkg = {};
        try {
          pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        } catch {
          // 없으면 pnpm 이 준 값만
        }
        const platform = !!(pkg.os || pkg.cpu);
        const name = platform ? platformFamily(p.name) : p.name;
        const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
        const url = p.homepage || pkg.homepage || (repo ? repo.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^github:/, 'https://github.com/') : '') || `https://www.npmjs.com/package/${p.name}`;
        const key = `${name}@${version}`;
        if (!byKey.has(key)) byKey.set(key, { key, name, version, license: license || '알 수 없음', url, dir, platform, example: platform ? p.name : undefined });
      });
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// ── Python ────────────────────────────────────────────────────────────────

const PY_DIR = () => join(ROOT, 'cli', 'python');

/** uv.lock 의 client·server extra 고정 목록(uv export --frozen — 네트워크 없음). 우리 패키지(axlab-server)는 뺀다. */
export function pythonRequirements() {
  const out = execFileSync(
    'uv',
    ['export', '--frozen', '--extra', 'client', '--extra', 'server', '--no-dev', '--no-emit-project', '--no-emit-package', 'axlab-server', '--no-hashes', '--no-header', '--no-annotate'],
    { cwd: PY_DIR(), encoding: 'utf8' },
  );
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('-'));
}
const reqKey = (line) => line.split(';')[0].trim().toLowerCase().replace(/[-_.]+/g, '-');

function parseMetadata(text) {
  const head = text.replace(/\r\n/g, "\n").split(/\n\n/)[0];
  const fields = {};
  let last = null;
  for (const line of head.split('\n')) {
    if (/^\s/.test(line) && last) {
      fields[last][fields[last].length - 1] += '\n' + line.trim();
      continue;
    }
    const m = /^([A-Za-z-]+):\s?(.*)$/.exec(line);
    if (!m) continue;
    last = m[1].toLowerCase();
    (fields[last] ??= []).push(m[2]);
  }
  return fields;
}

function pyLicense(f) {
  const expr = f['license-expression']?.[0];
  if (expr) return expr;
  // License 칸은 자유 문장(원문 전체·"Dual License" 등)일 때가 많다 — 분류자(classifier)를 먼저
  const cls = (f.classifier ?? []).filter((c) => c.startsWith('License ::')).map((c) => c.split('::').pop().trim());
  if (cls.length) return cls.join(' OR ');
  const lic = f.license?.[0]?.split('\n')[0]?.trim();
  if (lic && lic.length <= 60 && !/^UNKNOWN$/i.test(lic)) return lic;
  return '알 수 없음';
}
function pyUrl(f, name) {
  const urls = (f['project-url'] ?? []).map((u) => u.split(',').map((s) => s.trim()));
  const pick = urls.find(([k]) => /^(homepage|home|source|repository|source code)$/i.test(k)) ?? urls[0];
  return f['home-page']?.[0] || pick?.[1] || `https://pypi.org/project/${name}/`;
}

// 고정 목록을 플랫폼별 대상 폴더에 의존성 없이 설치해 dist-info 를 읽는다(만들 때만 — uv 캐시 또는 PyPI).
// 표식 없는 줄은 지금 PC 플랫폼 한 번, 표식(sys_platform·python_full_version 등)이 있는 줄은 세 플랫폼 × 파이썬 3.11·3.14.
const PY_PLATFORMS = ['aarch64-apple-darwin', 'x86_64-manylinux_2_28', 'x86_64-pc-windows-msvc'];
export function collectPython() {
  const lines = pythonRequirements();
  const work = mkdtempSync(join(tmpdir(), 'axlab-notices-'));
  const found = new Map();
  try {
    const plain = lines.filter((l) => !l.includes(';'));
    const marked = lines.filter((l) => l.includes(';'));
    // 표식에는 파이썬 버전 조건도 있다(soupsieve 등) — 지원 범위 양 끝(3.11·3.14)으로 각각
    const runs = [{ platform: null, py: '3.11', reqs: plain }, ...PY_PLATFORMS.flatMap((platform) => ['3.11', '3.14'].map((py) => ({ platform, py, reqs: marked })))];
    for (const [i, run] of runs.entries()) {
      if (!run.reqs.length) continue;
      const req = join(work, `req-${i}.txt`);
      const target = join(work, `t-${i}`);
      writeFileSync(req, run.reqs.join('\n') + '\n');
      const args = ['pip', 'install', '--quiet', '--no-deps', '--target', target, '--python-version', run.py, '-r', req];
      if (run.platform) args.push('--python-platform', run.platform);
      execFileSync('uv', args, { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
      if (!existsSync(target)) continue;
      for (const d of readdirSync(target).filter((x) => x.endsWith('.dist-info'))) {
        const meta = parseMetadata(readFileSync(join(target, d, 'METADATA'), 'utf8'));
        if (!meta.name || !meta.version) throw new Error(`METADATA 를 읽지 못했어요: ${d}`);
        const name = meta.name[0];
        const version = meta.version[0];
        const key = `${name.toLowerCase().replace(/[-_.]+/g, '-')}==${version}`;
        if (found.has(key)) continue;
        const texts = [...licenseFiles(join(target, d)), ...licenseFiles(join(target, d, 'licenses'))];
        // 라이선스 파일이 하위 폴더에 있는 wheel(licenses/<경로>/LICENSE)
        const nested = join(target, d, 'licenses');
        if (existsSync(nested)) {
          for (const sub of readdirSync(nested)) {
            if (statSync(join(nested, sub)).isDirectory()) texts.push(...licenseFiles(join(nested, sub)).map((t) => ({ ...t, file: `${sub}/${t.file}` })));
          }
        }
        found.set(key, { key, name, version, license: pyLicense(meta), url: pyUrl(meta, name), texts });
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const want = new Set(lines.map((l) => {
    const [n, v] = l.split(';')[0].trim().split('==');
    return `${n.toLowerCase().replace(/[-_.]+/g, '-')}==${v}`;
  }));
  const missing = [...want].filter((k) => !found.has(k));
  if (missing.length) throw new Error(`Python 패키지 메타데이터를 찾지 못했어요: ${missing.join(', ')}`);
  return [...found.values()].filter((p) => want.has(p.key)).sort((a, b) => a.key.localeCompare(b.key));
}

// ── 앱이 담는 자산 ─────────────────────────────────────────────────────────

function collectAssets(npm) {
  const out = [];
  const fontsDir = join(ROOT, 'public', 'fonts');
  const fonts = readdirSync(fontsDir).filter((f) => f.endsWith('.woff2')).sort();
  out.push({
    name: 'IBM Plex Sans KR · IBM Plex Mono (글꼴)',
    where: `public/fonts/ (${fonts.join(', ')})`,
    license: 'OFL-1.1',
    url: 'https://github.com/IBM/plex',
    texts: [{ file: 'public/fonts/OFL.txt', text: clean(readFileSync(join(fontsDir, 'OFL.txt'), 'utf8')) }],
  });
  const pdf = npm.find((p) => p.name === 'pdfjs-dist');
  if (pdf) {
    const read = (rel) => ({ file: `pdfjs-dist/${rel}`, text: clean(readFileSync(join(pdf.dir, rel), 'utf8')) });
    out.push(
      { name: 'pdf.js 표준 글꼴 — Foxit', where: 'public/pdfjs/standard_fonts/Foxit*.pfb', license: 'BSD-3-Clause (PDFium)', url: 'https://pdfium.googlesource.com/pdfium/', texts: [read('standard_fonts/LICENSE_FOXIT')] },
      { name: 'pdf.js 표준 글꼴 — Liberation Sans', where: 'public/pdfjs/standard_fonts/LiberationSans-*.ttf', license: 'OFL-1.1', url: 'https://github.com/liberationfonts', texts: [read('standard_fonts/LICENSE_LIBERATION')] },
      { name: 'pdf.js CMap 자료(Adobe)', where: 'public/pdfjs/cmaps/', license: 'BSD-3-Clause (Adobe)', url: 'https://github.com/adobe-type-tools/cmap-resources', texts: [read('cmaps/LICENSE')] },
      { name: 'pdf.js ICC 프로필', where: 'public/pdfjs/iccs/', license: 'CC0-1.0', url: 'https://github.com/mozilla/pdf.js', texts: [read('iccs/LICENSE')] },
      {
        name: 'pdf.js wasm 디코더(OpenJPEG·JBIG2(PDFium)·qcms)',
        where: 'public/pdfjs/wasm/',
        license: 'BSD-2-Clause · BSD-3-Clause · MIT · Apache-2.0',
        url: 'https://github.com/mozilla/pdf.js',
        texts: ['wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_PDFJS_OPENJPEG', 'wasm/LICENSE_JBIG2', 'wasm/LICENSE_PDFJS_JBIG2', 'wasm/LICENSE_QCMS', 'wasm/LICENSE_PDFJS_QCMS'].filter((r) => existsSync(join(pdf.dir, r))).map(read),
      },
    );
    if (existsSync(join(pdf.dir, 'wasm', 'quickjs-eval.wasm'))) {
      // pdfjs-dist 패키지에는 이 원문이 없다 — pdf.js 저장소 external/quickjs/ 의 두 파일을 scripts/third-party-texts/quickjs/ 에 그대로 옮겨 뒀다.
      const vend = (f) => ({ file: `pdf.js external/quickjs/${f}`, text: clean(readFileSync(join(ROOT, 'scripts', 'third-party-texts', 'quickjs', f), 'utf8')) });
      out.push({ name: 'pdf.js QuickJS 실행기(quickjs-eval.wasm)', where: 'public/pdfjs/wasm/quickjs-eval.*', license: 'MIT (QuickJS — Fabrice Bellard·Charlie Gordon / pdf.js.quickjs — Mozilla Foundation)', url: 'https://bellard.org/quickjs/', texts: [vend('LICENSE_QUICKJS'), vend('LICENSE_PDFJS_QUICKJS')] });
    }
  }
  return out;
}

// 패키지에 원문 파일이 없을 때: 널리 쓰는 두 라이선스는 SPDX 표준 문구를 붙인다(저작권자는 package.json author).
const COPYLEFT_TEXT = [
  // 원문 제목 줄만 본다(PSF 원문의 "GPL-compatible" 같은 언급은 아님)
  [/^\s*GNU AFFERO GENERAL PUBLIC LICENSE\s*$/im, 'AGPL'],
  [/^\s*GNU LESSER GENERAL PUBLIC LICENSE\s*$/im, 'LGPL'],
  [/^\s*GNU GENERAL PUBLIC LICENSE\s*$/im, 'GPL'],
  [/^\s*Mozilla Public License,? Version 2\.0\s*$/im, 'MPL-2.0'],
];
const MIT_TEMPLATE = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
function standardText(p) {
  const note = '(패키지에 라이선스 파일이 없어 SPDX 표준 문구를 붙였습니다)';
  if (p.license === 'Apache-2.0') return [{ file: 'Apache-2.0 표준 문구', text: clean(readFileSync(join(ROOT, 'LICENSE'), 'utf8')) }];
  if (p.license === 'MIT') {
    let author = '';
    try {
      const pkg = JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8'));
      author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name ?? '';
    } catch {
      // 저작권자 모름
    }
    return [{ file: 'MIT 표준 문구', text: `${note}\n\n${MIT_TEMPLATE(author.replace(/\s*<[^>]*>|\s*\([^)]*\)/g, '').trim() || `the ${p.name} authors`)}` }];
  }
  return [];
}

// ── 문서 ──────────────────────────────────────────────────────────────────

export function manifestOf(npm, python) {
  return { npm: npm.map((p) => p.key), python: python.map((p) => p.key) };
}

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const fence = (text) => {
  const ticks = text.includes('```') ? '~~~~' : '```';
  return `${ticks}text\n${text}\n${ticks}`;
};

export function render({ npm, python, assets }) {
  const manifest = manifestOf(npm, python);
  const all = [
    ...npm.map((p) => ({ ...p, eco: 'npm' })),
    ...python.map((p) => ({ ...p, eco: 'Python' })),
    ...assets.map((a) => ({ ...a, eco: '자산', key: a.name, version: '' })),
  ];
  // 원문: npm 은 패키지 폴더에서, Python·자산은 모은 것
  const texts = new Map(); // hash → { text, owners[] }
  for (const p of all) {
    let list = p.eco === 'npm' ? licenseFiles(p.dir) : p.texts;
    if (!list.length) list = standardText(p);
    p.textIds = [];
    for (const t of list) {
      const id = sha(t.text);
      if (!texts.has(id)) texts.set(id, { text: t.text, owners: [] });
      texts.get(id).owners.push(`${p.eco === '자산' ? p.name : p.key} (${basename(t.file)})`);
      p.textIds.push(id);
    }
  }
  // 라이선스 이름은 허용형인데 원문에 copyleft 문구가 든 경우(예: pyzmq 가 libzmq(MPL-2.0)를 담음)도 검토 목록에
  for (const p of all) {
    const hits = [...new Set(p.textIds.flatMap((id) => COPYLEFT_TEXT.filter(([re]) => re.test(texts.get(id).text)).map(([, n]) => n)))];
    if (hits.length && classify(p.license) === 'permissive') p.textFlag = hits.join('·');
  }
  // 라이선스를 알 수 없는 구성 요소가 남으면 고지가 불완전하다 — 만들지 않고 멈춘다(원문을 찾아 채운 뒤 다시)
  const unknown = all.filter((p) => classify(p.license) === 'unknown');
  if (unknown.length) throw new Error(`라이선스를 알 수 없는 구성 요소: ${unknown.map((p) => (p.eco === '자산' ? p.name : p.key)).join(', ')}`);
  const review = all.filter((p) => classify(p.license) !== 'permissive' || p.textFlag);
  const L = [];
  L.push('<!-- 이 파일은 node scripts/third-party-notices.mjs 가 만든다 — 손으로 고치지 말 것. 아래 목록은 lock 과 맞는지 확인(--check)에 쓴다. -->');
  L.push('<!-- axlab-third-party-manifest');
  L.push(JSON.stringify(manifest));
  L.push('-->');
  L.push('');
  L.push('# AXLAB 서드파티 고지 (Third-Party Notices)');
  L.push('');
  L.push('AXLAB 은 Apache License 2.0 으로 배포됩니다(Copyright 2026 주식회사 똑똑한청년들 / DDOK Inc. — `LICENSE`, `NOTICE`).');
  L.push('AXLAB 과 함께 배포되거나 설치되는 서드파티 구성 요소와 그 라이선스는 아래와 같습니다. 각 구성 요소는 자기 라이선스를 따릅니다.');
  L.push('');
  L.push(`- npm: 운영 의존성 ${npm.length}개(Docker 이미지의 node_modules 와 같은 배포 트리 — 선택 peer 로만 닿는 패키지는 빼고, 서버 번들은 이보다 적게 담음. OS·CPU 전용 바이너리는 \`계열-*\` 로 묶음)`);
  L.push(`- Python: \`axlab[client]\`·\`axlab[server]\` 가 설치하는 패키지 ${python.length}개(cli/python/uv.lock 고정 버전 — PyPI 에서 각자 설치됨)`);
  L.push(`- 앱에 든 글꼴·자산 ${assets.length}건`);
  L.push('');
  L.push('## 조건이 붙은 라이선스와 지키는 방법');
  L.push('');
  L.push('모든 구성 요소의 라이선스가 확인돼 있습니다. 아래는 그중 고지 외에 조건이 붙는 것과 그 내용입니다. AXLAB 은 이들을 수정하지 않고 그대로 사용하며, 각 원문은 이 문서 끝에 실었습니다.');
  L.push('');
  if (!review.length) L.push('없음.');
  else {
    L.push('| 구분 | 구성 요소 | 라이선스 | 조건 유형 | 조건 |');
    L.push('|---|---|---|---|---|');
    for (const p of review) {
      const kind = p.textFlag ? `원문에 ${p.textFlag}` : { copyleft: 'copyleft', unknown: '알 수 없음', attention: '주의' }[classify(p.license)];
      const note = p.textFlag ? obligationOf(p.textFlag) + ' — 패키지가 담은 하위 구성 요소의 라이선스' : obligationOf(p.license);
      L.push(`| ${p.eco} | ${esc(p.eco === '자산' ? p.name : p.key)} | ${esc(p.license)} | ${esc(kind)} | ${esc(note)} |`);
    }
  }
  L.push('');
  const table = (title, rows) => {
    L.push(`## ${title}`);
    L.push('');
    L.push('| 이름 | 버전 | 라이선스 | 주소 | 원문 |');
    L.push('|---|---|---|---|---|');
    for (const p of rows) {
      const label = p.example ? `${p.name} (예: ${p.example})` : p.name;
      L.push(`| ${esc(label)} | ${esc(p.version)} | ${esc(p.license)} | ${esc(p.url)} | ${p.textIds.length ? p.textIds.map((id) => `[${id}](#license-${id})`).join(' ') : '패키지에 없음'} |`);
    }
    L.push('');
  };
  table('npm 패키지', npm.map((p) => ({ ...p, textIds: all.find((a) => a.eco === 'npm' && a.key === p.key).textIds })));
  table('Python 패키지', python.map((p) => ({ ...p, textIds: all.find((a) => a.eco === 'Python' && a.key === p.key).textIds })));
  L.push('## 글꼴·자산');
  L.push('');
  L.push('| 이름 | 위치 | 라이선스 | 주소 | 원문 |');
  L.push('|---|---|---|---|---|');
  for (const a of all.filter((x) => x.eco === '자산')) L.push(`| ${esc(a.name)} | ${esc(a.where)} | ${esc(a.license)} | ${esc(a.url)} | ${a.textIds.length ? a.textIds.map((id) => `[${id}](#license-${id})`).join(' ') : '없음'} |`);
  L.push('');
  L.push('## 라이선스 원문');
  L.push('');
  L.push('패키지에 든 라이선스·고지 파일을 그대로 옮겼습니다. 같은 문구는 한 번만 싣고 해당 구성 요소를 함께 적었습니다.');
  L.push('');
  for (const [id, t] of [...texts.entries()].sort((a, b) => a[1].owners[0].localeCompare(b[1].owners[0]))) {
    L.push(`### license-${id}`);
    L.push('');
    L.push(`적용: ${t.owners.join(', ')}`);
    L.push('');
    L.push(fence(t.text));
    L.push('');
  }
  return L.join('\n');
}

// ── 확인 ──────────────────────────────────────────────────────────────────

export function readManifest(text) {
  const m = MANIFEST_RE.exec(text);
  return m ? JSON.parse(m[1]) : null;
}

/** 어긋난 점 목록(비면 최신). python: false 면 Python 쪽은 보지 않는다(uv 없는 곳). */
export function checkNotices({ python = true } = {}) {
  const problems = [];
  const file = join(ROOT, OUT);
  if (!existsSync(file)) return [`${OUT} 이 없어요`];
  const text = readFileSync(file, 'utf8');
  const manifest = readManifest(text);
  if (!manifest) return [`${OUT} 에 목록(axlab-third-party-manifest)이 없어요`];
  // osOnly: 목록에 있지만 이 OS 에 설치되지 않는 OS·CPU 전용 계열(`*` 가 든 키 — 예 macOS 전용 fsevents 는 Linux·Windows 에 없다)은 남음으로 치지 않는다.
  // 목록은 macOS 에서 만든다(개발 PC). 이 PC 에 깔렸는데 목록에 없는 것(빠짐)은 어느 OS 에서나 실패.
  const diff = (label, want, got, osOnly = false) => {
    const w = new Set(want);
    const g = new Set(got);
    const added = [...w].filter((k) => !g.has(k));
    const removed = [...g].filter((k) => !w.has(k) && !(osOnly && k.includes('*')));
    if (added.length || removed.length) problems.push(`${label}: 빠짐 [${added.join(', ')}] · 남음 [${removed.join(', ')}]`);
  };
  diff('npm', collectNpm().map((p) => p.key), manifest.npm, true);
  if (python) {
    diff('Python', pythonRequirements().map((l) => {
      const [n, v] = l.split(';')[0].trim().split('==');
      return `${reqKey(n)}==${v}`;
    }), manifest.python);
  }
  for (const [dir, files] of Object.entries(COPIES)) {
    for (const f of files) {
      const copy = join(ROOT, dir, f);
      if (!existsSync(copy) || readFileSync(copy, 'utf8') !== readFileSync(join(ROOT, f), 'utf8')) problems.push(`${dir}/${f} 가 루트 ${f} 와 달라요`);
    }
  }
  return problems;
}

function writeCopies() {
  for (const [dir, files] of Object.entries(COPIES)) for (const f of files) writeFileSync(join(ROOT, dir, f), readFileSync(join(ROOT, f)));
}

// ── 실행 ──────────────────────────────────────────────────────────────────

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const problems = checkNotices({ python: !process.argv.includes('--skip-python') });
    if (problems.length) {
      console.error(`${OUT} 이 지금 의존성과 맞지 않아요 — node scripts/third-party-notices.mjs 로 다시 만드세요:\n` + problems.map((p) => `  - ${p}`).join('\n'));
      process.exit(1);
    }
    console.log(`${OUT}: 최신`);
  } else {
    const npm = collectNpm();
    const python = collectPython();
    const assets = collectAssets(npm);
    writeFileSync(join(ROOT, OUT), render({ npm, python, assets }) + '\n');
    writeCopies();
    const flagged = [...npm, ...python, ...assets].filter((p) => classify(p.license) !== 'permissive');
    console.log(`${OUT}: npm ${npm.length} · Python ${python.length} · 자산 ${assets.length}`);
    if (flagged.length) console.log('검토 표시:\n' + flagged.map((p) => `  - ${p.key ?? p.name}: ${p.license}`).join('\n'));
  }
}
