// pdf.js 워커·보조 파일을 public/pdfjs/ 로 복사한다(교안 PDF 보기 — CDN 없이 같은 서버에서 받는다).
// dev·build 전에 돈다(package.json). public/pdfjs 는 git 에 넣지 않는다.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const out = join(root, 'public', 'pdfjs');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(pkg, 'build', 'pdf.worker.min.mjs'), join(out, 'pdf.worker.min.mjs'));
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(join(pkg, dir), join(out, dir), { recursive: true });
console.log('pdfjs assets → public/pdfjs');
