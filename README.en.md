# AXLAB

[한국어](README.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · License [Apache-2.0](LICENSE)

> **The user interface is Korean-only for now.** Server messages, the banner and most documentation are in Korean; this page is an English overview.

AXLAB is a real-time lecture and hands-on lab platform for instructors. Run the server on the instructor's PC, and students on the same Wi-Fi open `http://<instructor PC IPv4>:<port>` in a browser to follow the slides, take quizzes and chat. One command on a student's PC puts that PC's Jupyter or VS Code into a lab pane inside the lecture screen; the instructor sees every seat's status and can open a student's lab environment to help. No cloud account or internet service is needed — all data stays in one folder on the instructor's PC.

<!-- screenshot: instructor lecture screen (slides + lab pane + chat) -->

## Features

- **Lecture view** — PDF and HTML slides; when the instructor turns on page sharing, students follow the instructor's page.
- **Lab pane** — the student's own IDE (Jupyter by default, VS Code or code-server optional) embedded in the lecture page. The student PC makes one outbound connection and opens no inbound ports.
- **Seats view** — connection status and resource usage per student PC; the instructor can open a student's lab environment.
- **Quizzes** — server-side grading, hidden answers, drafts, automatic submission at the deadline.
- **Files** — upload/download and submission boxes.
- **Real-time chat** — channels, DMs, threads, reactions.
- **Sign-in options** — course PIN + entry password + nickname (no account), roster accounts created by the instructor (CSV), operator-configured external login (OIDC/OAuth2 — requires a public domain).
- **Operator settings** — operator info, terms/privacy links, signup consent, minimum age and a login notice in one config file.

## Requirements

| | |
|---|---|
| Instructor PC (server) | Windows 10+ (x64), macOS 13+ (Apple Silicon and Intel), Linux (glibc, x64 and arm64) |
| Student PC (lab client) | Any Windows/macOS/Linux machine that runs Python 3.11–3.14 — the one-line command installs [uv](https://docs.astral.sh/uv/) and Python as needed |
| Browser | Recent Chrome, Edge or Safari (Chrome 125+, Safari 18+) |
| Network | Instructor and students on the same LAN/Wi-Fi. Server port 3000, lab ports 3100–3999 (one per seat) |
| Permissions | No admin rights. **Allow** the firewall prompt the OS shows on first run |

No server packages exist for musl Linux (Alpine), Windows arm64 or 32-bit systems — use [Docker](#docker) or run from source ([CONTRIBUTING.md](CONTRIBUTING.md)).

## Quick start — instructor PC

```bash
# if uv is installed
uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"

# macOS/Linux without uv
curl -LsSf https://astral.sh/uv/install.sh | sh && ~/.local/bin/uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"
```

```powershell
# Windows (PowerShell) without uv — the installer does not update this window's PATH, so uvx is called by full path
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"; & "$env:USERPROFILE\.local\bin\uvx.exe" --python ">=3.11,<3.15" "axlab[server]==0.2.0"
```

The banner shows the LAN address, a first-setup code and the one-line command for students. Use `server --port <n>` / `--data-dir <dir>` to change the port or data folder. Stop with Ctrl+C.

## First setup

Open `http://localhost:3000/setup` **in a browser on the server PC** — no setup code is needed there. From another PC (`http://<address>/setup`) enter the setup code printed in the terminal. The account you create becomes the first instructor.

## Running a class

1. Create a course and set its PIN and entry password (optionally import a roster CSV, add assistants).
2. Students open the banner address and join with the PIN, entry password and a nickname (or their roster account).
3. Students run the line from the banner (or the lab pane) on their PC:

   ```bash
   curl -fsSL http://<instructor-ip>:3000/join | sh      # macOS/Linux
   ```

   ```powershell
   irm http://<instructor-ip>:3000/join.ps1 | iex         # Windows PowerShell
   ```

   It installs the client matching the server version, opens a browser to sign in and "sit" at the seat; the PC's IDE then appears in the lab pane. Keep the terminal open during class. Details: [`cli/python/README.md`](cli/python/README.md) (Korean).
4. The instructor watches seats and opens a student's lab environment when needed (the student sees an "instructor is viewing" banner).

## Data, backup, upgrade, uninstall

- Data lives in `~/axlab-data` (`axlab.db`, `files/`, `secret`, `axlab.yaml`). Back up by copying the folder with the server stopped.
- Upgrade by running the same line with the new version number; migrations run forward-only on start (keep a backup).
- Uninstall: stop the server, delete the data folder, run `uv cache clean`. On student PCs delete `~/.axlab/` and `~/axlab/`.

## Troubleshooting student connections

| Symptom | Check |
|---|---|
| Address does not open | Same Wi-Fi? Address typed exactly, including `http://`? |
| Same Wi-Fi but still blocked | Guest Wi-Fi / AP (client) isolation blocks device-to-device traffic |
| Works only on the instructor PC | Firewall prompt allowed (macOS "Allow incoming connections", Windows "Allow access" on private and public networks)? |
| Worked yesterday, not today | The instructor PC's IP may have changed — restart and share the new banner |
| Server fails with a port error | Port in use — free it or use `server --port 4000` |

## Security notes

- **The classroom LAN mode is plain HTTP.** Anyone on the same Wi-Fi can sniff the instructor session cookie, lab cookies and seat tokens, or tamper with the `/join` script. Use a trusted, isolated network, or run behind an HTTPS reverse proxy (`AXLAB_PUBLIC_URL`).
- **Instructors and assistants can open a student's lab environment**, which is equivalent to running code and a terminal under that student's OS account. Tell students beforehand.
- **Consent for students under 14 is the operator's responsibility.** `legal.min_age` in `axlab.yaml` only adds an age check to self-signup screens; roster accounts and PIN entry are not covered.
- Report vulnerabilities via [SECURITY.md](SECURITY.md).

## Configuration

`axlab.yaml` in the data folder (commented template created on first run, see [`axlab.example.yaml`](axlab.example.yaml)) and environment variables ([`.env.example`](.env.example)); environment variables win. External login: [`docs/oss-external-login.md`](docs/oss-external-login.md). Reverse proxy and lab origins: [`docs/okf/operations.md`](docs/okf/operations.md).

## Docker

```bash
docker compose -f deploy/compose.yml up -d --build
```

The image is built locally from [`deploy/Dockerfile`](deploy/Dockerfile); no prebuilt public image is published yet. See the comments in [`deploy/compose.yml`](deploy/compose.yml) for lab ports and the LAN address.

## License

[Apache License 2.0](LICENSE) — Copyright 2026 주식회사 똑똑한청년들 (DDOK Inc.). See [`NOTICE`](NOTICE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Development setup: [CONTRIBUTING.md](CONTRIBUTING.md). Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
