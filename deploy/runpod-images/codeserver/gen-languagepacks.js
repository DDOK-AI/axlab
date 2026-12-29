// code-server CLI(--install-extension)는 languagepacks.json 을 만들지 않아 --locale 이 무시된다.
// 설치된 언어팩 확장의 contributes.localizations 로 VS Code 서버가 읽는 형식 그대로 생성한다.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const base = path.join(process.env.HOME, ".local/share/code-server");
const extDir = path.join(base, "extensions");
const out = {};
for (const d of fs.readdirSync(extDir)) {
  let pkg; try { pkg = JSON.parse(fs.readFileSync(path.join(extDir, d, "package.json"), "utf8")); } catch { continue; }
  for (const loc of (pkg.contributes && pkg.contributes.localizations) || []) {
    const id = `${pkg.publisher}.${pkg.name}`.toLowerCase();
    const tr = {};
    for (const t of loc.translations || []) tr[t.id] = path.join(extDir, d, t.path);
    const hash = crypto.createHash("md5").update(`${id}@${pkg.version}`).digest("hex");
    out[loc.languageId.toLowerCase()] = { hash, extensions: [{ extensionIdentifier: { id }, version: pkg.version }], translations: tr, label: loc.localizedLanguageName || loc.languageName };
  }
}
fs.writeFileSync(path.join(base, "languagepacks.json"), JSON.stringify(out));
console.log("languagepacks:", Object.keys(out).join(","));
