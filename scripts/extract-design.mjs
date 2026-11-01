// 디자인 원본(design/source/*.dc.html)의 helmet CSS 를 화면별 래퍼 클래스로 스코프해
// src/styles/screens/*.css 로 뽑는다. 디자인이 갱신되면 다시 돌린다: pnpm design:css
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import prefixer from 'postcss-prefix-selector';

const root = path.resolve(import.meta.dirname, '..');
const srcDir = path.join(root, 'design/source');
const outDir = path.join(root, 'src/styles/screens');

const SCREENS = { 'Login.dc.html': 'login', 'Courses.dc.html': 'courses', 'Main.dc.html': 'main' };

// 같은 선택자·같은 문맥(@media 등)에서 !important 선언에 덮이는 일반 선언은 효과가 없다. 미리 지운다.
// 이유: Next(lightningcss) 압축이 같은 선택자 규칙을 합치면서 앞쪽 !important 규칙을 버리는 경우가 있다
// (예: .send-btn:disabled 가 두 번 나와 비활성 전송 버튼이 검게 보이던 문제).
function dropShadowedDecls() {
  return {
    postcssPlugin: 'drop-shadowed-decls',
    OnceExit(root) {
      const important = new Map(); // "문맥|선택자" → !important 속성 집합
      const keyOf = (rule) => {
        const ctx = [];
        for (let p = rule.parent; p && p.type !== 'root'; p = p.parent) ctx.push(p.type === 'atrule' ? `@${p.name} ${p.params}` : '');
        return ctx.join('/') + '|' + rule.selector;
      };
      root.walkRules((rule) => {
        const k = keyOf(rule);
        rule.walkDecls((d) => {
          if (d.important) (important.get(k) ?? important.set(k, new Set()).get(k)).add(d.prop);
        });
      });
      root.walkRules((rule) => {
        const props = important.get(keyOf(rule));
        if (!props) return;
        rule.walkDecls((d) => { if (!d.important && props.has(d.prop)) d.remove(); });
        if (!rule.nodes.length) rule.remove();
      });
    },
  };
}

fs.mkdirSync(outDir, { recursive: true });

for (const [file, name] of Object.entries(SCREENS)) {
  const html = fs.readFileSync(path.join(srcDir, file), 'utf8');
  const m = html.match(/<helmet>\s*<style>([\s\S]*?)<\/style>/);
  if (!m) throw new Error(`${file}: helmet <style> 없음`);
  const scope = `.s-${name}`;
  const css = m[1];

  const result = await postcss([
    // 글꼴은 전역 fonts.css 가 담당 — 디자인 도구의 /_blob 경로는 버린다
    { postcssPlugin: 'drop-font-face', AtRule: { 'font-face': (r) => r.remove() } },
    dropShadowedDecls(),
    prefixer({
      prefix: scope,
      transform(prefix, selector, prefixed) {
        if (selector === 'body' || selector === 'html') return prefix;
        if (selector === '*') return `${prefix}, ${prefix} *`;
        return prefixed;
      },
    }),
  ]).process(css, { from: undefined });

  const header = `/* 자동 생성: scripts/extract-design.mjs ← design/source/${file}. 직접 고치지 말 것 */\n`;
  fs.writeFileSync(path.join(outDir, `${name}.css`), header + result.css.trim() + '\n');
  console.log(`${file} → src/styles/screens/${name}.css`);
}
