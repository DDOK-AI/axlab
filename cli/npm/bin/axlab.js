#!/usr/bin/env node
// AXLAB CLI(npm) — 런타임 의존성 없음. 서버·교육생 PC 설치는 Python 패키지(uvx)로 한다.
const { version } = require("../package.json");

const [cmd] = process.argv.slice(2);

const HINTS = `AXLAB ${version} — 실시간 강의·실습 학습 지원 플랫폼

  강사 PC(서버)    uvx --python ">=3.11,<3.15" "axlab[server]==${version}"
  교육생 PC        curl -fsSL http://<강사PC주소>:<포트>/join | sh
                   (Windows PowerShell: irm http://<강사PC주소>:<포트>/join.ps1 | iex)`;

if (cmd === "--version" || cmd === "-v") {
  console.log(`axlab ${version}`);
} else {
  console.log(HINTS);
}
