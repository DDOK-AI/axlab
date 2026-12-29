// 운영(배포) node_modules 트리 — THIRD_PARTY_NOTICES 의 npm 목록과 Docker 이미지가 같은 규칙을 쓴다.
//
//   node scripts/prod-tree.mjs --prune   지금 폴더의 node_modules 에서 배포 트리 밖 패키지를 지운다(Docker prod-deps 단계, `pnpm prune --prod` 뒤)
//
// 규칙(prodReachable): package.json `dependencies` 에서 시작해 각 패키지의 dependencies·optionalDependencies(설치된 것만)·
// **필수** peerDependencies 를 Node 해석(가까운 node_modules 부터 위로)으로 따라간다. **선택 peer(peerDependenciesMeta.optional)는
// 따라가지 않는다.** pnpm 은 lock 에 이미 풀린 선택 peer(next → @playwright/test, better-auth → vitest·drizzle-kit 등 — 개발 의존성이라
// 풀려 있음)를 `--prod` 설치에도 함께 깔지만, 앱은 그것들을 읽지 않는다. 다른 필수 간선으로 닿는 패키지는 그대로 남는다.
// pruneUnreachable 은 pnpm 가상 저장소(node_modules/.pnpm/<id>)에서 닿지 않는 패키지 칸을 지우고, 그리로 가던 링크(끊긴 링크)를 지운다.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const readPkg = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
};

/** Node 해석: from 에서 위로 올라가며 node_modules/<name> 을 찾는다(실경로). pnpm 은 의존성을 그 패키지와 같은 node_modules 에 둔다 */
function resolveFrom(from, name) {
  let cur = from;
  for (;;) {
    const cand = join(cur, 'node_modules', name);
    if (existsSync(join(cand, 'package.json'))) return realpathSync(cand);
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

/** 배포 트리의 패키지 폴더(실경로) 집합 — 맨 위 규칙 */
export function prodReachable(root) {
  const seen = new Set();
  const top = readPkg(root) ?? {};
  const queue = Object.keys(top.dependencies ?? {}).map((n) => resolveFrom(root, n)).filter(Boolean);
  while (queue.length) {
    const dir = queue.pop();
    if (seen.has(dir)) continue;
    seen.add(dir);
    const pkg = readPkg(dir) ?? {};
    const optionalPeer = (n) => !!pkg.peerDependenciesMeta?.[n]?.optional;
    const names = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}).filter((n) => !optionalPeer(n)),
    ]);
    // 패키지 폴더(…/node_modules/<이름> 또는 …/node_modules/@범위/<이름>) 바로 위 node_modules 의 부모부터 찾는다
    const nm = pkg.name?.startsWith('@') ? dirname(dirname(dir)) : dirname(dir);
    for (const n of names) {
      const d = resolveFrom(dirname(nm), n);
      if (d && !seen.has(d)) queue.push(d);
    }
  }
  return seen;
}

function entries(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** node_modules 폴더 하나의 패키지 자리들(@범위 아래까지) */
function slots(nm) {
  const out = [];
  for (const e of entries(nm)) {
    if (e.startsWith('.')) continue;
    if (e.startsWith('@')) for (const s of entries(join(nm, e))) out.push(join(nm, e, s));
    else out.push(join(nm, e));
  }
  return out;
}

const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const dangling = (p) => {
  try {
    statSync(p);
    return false;
  } catch {
    return true;
  }
};

/** 배포 트리 밖 패키지를 지운다. 돌려주는 값 = 지운 가상 저장소 칸 이름들 */
export function pruneUnreachable(root) {
  const keep = prodReachable(root);
  const store = join(root, 'node_modules', '.pnpm');
  const removed = [];
  for (const id of entries(store)) {
    if (id === 'node_modules' || id === 'lock.yaml') continue;
    const nm = join(store, id, 'node_modules');
    // 칸 하나 = 실제 패키지 폴더 하나(링크 아님) + 그 의존성 링크들
    const own = slots(nm).filter((p) => !isLink(p));
    if (own.length && own.every((p) => !keep.has(realpathSync(p)))) {
      rmSync(join(store, id), { recursive: true, force: true });
      removed.push(id);
    }
  }
  // 지운 칸으로 가던 링크: 남은 칸들·호이스팅 폴더(.pnpm/node_modules)·맨 위 node_modules
  const linkDirs = [join(root, 'node_modules'), join(store, 'node_modules'), ...entries(store).map((id) => join(store, id, 'node_modules'))];
  for (const nm of linkDirs) {
    for (const p of slots(nm)) if (isLink(p) && dangling(p)) unlinkSync(p);
    for (const e of entries(nm)) if (e.startsWith('@') && entries(join(nm, e)).length === 0) rmdirSync(join(nm, e)); // 빈 @범위 폴더
  }
  return removed;
}


if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes('--prune')) {
    console.error('사용법: node scripts/prod-tree.mjs --prune');
    process.exit(2);
  }
  const removed = pruneUnreachable(process.cwd());
  console.log(`[prod-tree] 배포 트리 밖 패키지 ${removed.length}개를 지웠어요`);
}
