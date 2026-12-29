// docs/wiki(원고) → GitHub 위키. 저장소 안의 상대 링크를 위키·저장소 주소로 바꿔 쓴다. 안내: docs/wiki/README.md
//   node scripts/build-wiki.mjs --check        끊긴 링크만 검사
//   node scripts/build-wiki.mjs <출력 폴더>     위키용 파일 쓰기(있던 다른 파일은 건드리지 않음)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://github.com/DDOK-AI/axlab';
const RAW = 'https://raw.githubusercontent.com/DDOK-AI/axlab/main';
const LINK = /(!?)\[((?:[^\[\]]|\[[^\]]*\])*)\]\(([^)\s]+)\)/g;

// GitHub 제목 앵커: 소문자, 글자·숫자·공백·-·_ 만 남기고 공백은 -
export const slug = (h) =>
  h
    .replace(/`/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/g, '-');
const outsideCode = (md, fn) =>
  md
    .split(/(^```[\s\S]*?^```$)/m)
    .map((part, i) => (i % 2 ? part : fn(part)))
    .join('');
const anchors = (md) => {
  const out = new Set();
  outsideCode(md, (t) => {
    for (const m of t.matchAll(/^#{1,6}\s+(.+)$/gm)) out.add(slug(m[1]));
    return t;
  });
  return out;
};

/** 원고 폴더를 읽어 { files: {이름: 위키용 내용}, errors: [끊긴 링크] } */
export function buildWiki(root = ROOT) {
  const dir = join(root, 'docs', 'wiki');
  /** @type {Record<string, string>} */
  const files = {};
  /** @type {string[]} */
  const errors = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'README.md')) {
    const src = readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n');
    files[name] = outsideCode(src, (text) =>
      text.replace(LINK, (all, bang, label, href) => {
        if (/^(https?:|mailto:)/.test(href)) return all;
        const [path, hash] = href.split('#');
        const target = path ? resolve(dir, decodeURIComponent(path)) : join(dir, name);
        const rel = relative(root, target).split(sep).join('/');
        if (rel.startsWith('..') || !existsSync(target)) {
          errors.push(`${name}: 없는 파일 ${href}`);
          return all;
        }
        if (hash && target.endsWith('.md') && !anchors(readFileSync(target, 'utf8').replace(/\r\n/g, '\n')).has(decodeURIComponent(hash))) errors.push(`${name}: 없는 제목 ${href}`);
        const tail = hash ? `#${hash}` : '';
        if (bang) return `![${label}](${RAW}/${encodeURI(rel)})`;
        if (dirname(target) === dir && !target.endsWith(`${sep}README.md`)) return `[${label}](${path ? encodeURI(path.replace(/\.md$/, '')) : ''}${tail})`;
        return `[${label}](${REPO}/blob/main/${encodeURI(rel)}${tail})`;
      }),
    );
  }
  return { files, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const arg = process.argv[2];
  if (!arg) {
    console.error('사용법: node scripts/build-wiki.mjs --check | <출력 폴더>');
    process.exit(2);
  }
  const { files, errors } = buildWiki();
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  if (arg !== '--check') {
    mkdirSync(arg, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(arg, name), text);
  }
  console.log(`위키 ${Object.keys(files).length}쪽 — 링크 정상`);
}
