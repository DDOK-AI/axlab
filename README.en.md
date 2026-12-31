# AXLP

**AX Learning Platform — real-time lectures and hands-on labs, run from one instructor PC**

[![License](https://img.shields.io/badge/license-Apache--2.0-1C3C83)](LICENSE)
[![PyPI](https://img.shields.io/pypi/v/axlp?color=1C3C83)](https://pypi.org/project/axlp/)

[한국어](README.md) · [Guides (Korean)](docs/wiki/Home.md) · [Releases](https://github.com/DDOK-AI/axlp/releases) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · License [Apache-2.0](LICENSE)

> **The user interface is Korean-only for now.** Server messages, the banner and most documentation are in Korean; this page is an English overview.

AXLP (AX Learning Platform) is a real-time lecture and hands-on lab platform for instructors. Run the server on the instructor's PC, and students on the same Wi-Fi open `http://<instructor PC IPv4>:<port>` in a browser to follow the slides, take quizzes and chat. One command on a student's PC puts that PC's Jupyter or VS Code into a lab pane inside the lecture screen; the instructor sees every seat's status and can open a student's lab environment to help. No cloud account or internet service is needed — all data stays in one folder on the instructor's PC (unless you turn on the optional [RunPod labs](#runpod-labs), which run lab environments on the instructor's RunPod account).

![Instructor lecture screen: annotating a slide while sharing the page with students](docs/images/lecture.png)

The classroom view places student desks in front of the instructor's, so you can see who is connected and who dropped off:

![Classroom view with twelve student desks, one of them disconnected](docs/images/seats.png)

<table>
<tr>
<td width="50%"><img src="docs/images/learn.png" alt="Slides with the instructor ink on the left, Jupyter on the student PC on the right"></td>
<td width="50%"><img src="docs/images/seat-view.png" alt="A student Jupyter opened from the classroom view"></td>
</tr>
<tr>
<td align="center"><b>Student screen</b><br>Slides that follow the instructor, next to Jupyter on the student's own PC</td>
<td align="center"><b>Helping a student</b><br>Click a monitor in the classroom to open that student's lab</td>
</tr>
<tr>
<td width="50%"><img src="docs/images/quiz.png" alt="Quiz submission table"></td>
<td width="50%"><img src="docs/images/prep.png" alt="Course settings with slides, packages and materials"></td>
</tr>
<tr>
<td align="center"><b>Quizzes</b><br>Who submitted, and how they scored</td>
<td align="center"><b>Course setup</b><br>Slides, packages and practice materials in one place</td>
</tr>
</table>

## Quick start — instructor PC

```bash
# if uv is installed
uvx --python ">=3.11.5,<3.15" "axlp[server]==1.0.1"
```

```bash
# macOS / Linux without uv
curl -LsSf https://astral.sh/uv/install.sh | sh && ~/.local/bin/uvx --python ">=3.11.5,<3.15" "axlp[server]==1.0.1"
```

```powershell
# Windows (PowerShell) without uv — the installer does not update this window's PATH, so uvx is called by full path
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"; & "$env:USERPROFILE\.local\bin\uvx.exe" --python ">=3.11.5,<3.15" "axlp[server]==1.0.1"
```

> The one-line server install works on **Windows x64**, **macOS 13+ (Apple Silicon and Intel)** and **Linux (glibc, x64 and arm64)**. Elsewhere, such as Alpine, run the server with [Docker](#docker) or [from source](CONTRIBUTING.md).

The banner shows the LAN address, a first-setup code and the one-line command for students. Use `server --port <n>` / `--data-dir <dir>` to change the port or data folder. Stop with Ctrl+C and run the same line to start again; accounts and courses stay in `~/axlp-data`. To upgrade, see [Data, backup, upgrade, uninstall](#data-backup-upgrade-uninstall).

## How it works

```mermaid
flowchart LR
  T["Instructor browser"] --> S
  L["Student browser"] --> S
  S["Instructor PC — axlp[server]<br/>slides · ink · quizzes · chat · lab relay"]
  C["Student PC — axlp[client]<br/>Jupyter · VS Code"] -- "one outbound connection" --> S
  S --- D[("one data folder")]
  S -. "optional" .-> R["RunPod<br/>cloud labs"]
```

## Features

v1 focuses on three things — **slides + live annotation**, **hands-on labs** and **basic assessment (quizzes)**.

**Slides + annotation**
- **Slides** — PDF (in-app pdf.js) and HTML (single file or zip) decks; when the instructor turns on page sharing, students follow the instructor's page.
- **Annotation** — a floating toolbar over the deck: pen, highlighter, line, rectangle, text, eraser. The instructor's ink reaches every student live (including the stroke being drawn); students can keep private notes only they see. Undo/redo and per-page replay.

**Hands-on labs**
- **Lab pane** — the student's own IDE (Jupyter by default, VS Code or code-server optional) embedded in the lecture page. The student PC makes one outbound connection and opens no inbound ports.
- **Classroom view** — student desks laid out in front of the instructor's, in a fixed order, with connection status, resource usage and package-install status; the instructor can open a student's lab environment or revoke a seat.
- **RunPod labs (optional)** — instead of student PCs, open a cloud Jupyter or VS Code (GPU optional) per student on the instructor's RunPod account and show it in the lab pane. Work persistence (S3, network volume or none), cost safeguards and scheduled starts are set per course. See [RunPod labs](#runpod-labs).
- **Lab setup** — practice materials the instructor uploads (files/zip) are extracted into each seated student's work folder (**missing files only**, never overwriting the student's edits); course environment variables go to the work folder's `.env`; practice packages (presets + extra requirement lines) are installed into a per-course venv and wired to the Jupyter kernel and VS Code. With an OpenRouter management key the course issues each student a spending-limited key into `.env`.

**Basic assessment**
- **Quizzes** — multiple choice and short answer, server-side grading, hidden answers, drafts, automatic submission at the deadline, submission overview for the instructor.

**Also**
- **Files** — upload/download/preview (images, text, PDF) and submission boxes, with upload quotas.
- **Real-time chat** — channels, DMs, threads, reactions.
- **Sign-in options** — course PIN + entry password + nickname (no account), roster accounts created by the instructor (CSV), operator-configured external login (OIDC/OAuth2 — requires a public domain).
- **Audit log and logs** — who did what and when (sign-ins, settings changes, an instructor opening a student's lab, …); students can see who opened their lab pane. See [Logs and audit records](#logs-and-audit-records).
- **Operator settings** — operator info, terms/privacy links, signup consent, minimum age, a login notice and audit retention in one config file.

Out of scope for v1: AI tutor, assessment leaderboard.

## Requirements

| | |
|---|---|
| Instructor PC (server) | Windows 10+ (x64), macOS 13+ (Apple Silicon and Intel), Linux (glibc, x64 and arm64) |
| Student PC (lab client) | Any Windows/macOS/Linux machine that runs Python 3.11.5–3.14 — the one-line command installs [uv](https://docs.astral.sh/uv/) and Python as needed |
| Browser | Recent Chrome, Edge or Safari (Chrome 125+, Safari 18+) |
| Network | Instructor and students on the same LAN/Wi-Fi. Server port 3000, lab ports 3100–3999 (one per seat) |
| Permissions | No admin rights. **Allow** the firewall prompt the OS shows on first run |

On any other instructor PC, use [Docker](#docker) or run from source ([CONTRIBUTING.md](CONTRIBUTING.md)). Packages for musl Linux (Alpine), Windows arm64 and 32-bit systems are not planned.

## First setup

The banner prints a **first-setup link** (`http://localhost:3000/setup#code=XXXX-XXXX`). Open it in a browser on the server PC and the setup-code field is already filled in. The code is required wherever you open the page — the part after `#` is never sent to the server. From another PC (`http://<address>/setup`) type the setup code printed in the terminal. The account you create becomes the first instructor.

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
4. The instructor watches seats and opens a student's lab environment when needed (the student sees an "instructor is viewing" banner and a record of who opened their lab pane).
5. Optional lab setup — course settings → **학습 도구** (learning tools) for materials, packages and environment variables; **관리 키** (management keys) for the OpenRouter key and per-student keys. Seated PCs receive changes as soon as they are saved.
6. Quizzes — create a quiz in the quiz tab, add questions and publish. Students take and submit it; the instructor sees submissions and scores under quiz management → 응시 현황.

## Annotating slides

Upload a PDF or HTML deck under course settings → 학습 도구 → 교안·실습 and the annotation toolbar appears on the slides view. Ink from the instructor (and assistants with files/notice permission) is shared with everyone; what a student draws is a private note only they see.

| Key | Action |
|---|---|
| `P` `H` `L` `R` `T` `E` `V` | pen, highlighter, line, rectangle, text, eraser, select (move text, double-click to edit) |
| press the active tool again, or `Esc` | stop annotating (clicks and scrolling go to the deck again) |
| `Ctrl/Cmd+Z`, `Shift+Ctrl/Cmd+Z` | undo, redo |

Shortcuts work by key position, so they also work with a Korean input method. The toolbar can be dragged, snapped to an edge or collapsed. Students can hide the instructor's ink and toggle "follow the instructor" (jump to the instructor's page while page sharing is on). Replay plays a page's shared (instructor) ink back over the slide in drawing order. Replacing the deck file deletes the previous deck's ink.

## RunPod labs

When students cannot install a lab environment or need a GPU, switch the course's lab backend to **RunPod** under course settings → 학습 도구 → 실습 환경. When a student presses 실습 열기 (open lab), the server creates a pod (cloud container) for that student on the instructor's RunPod account and shows the pod's Jupyter or VS Code directly in the lab pane. Students need only a browser.

**Requirements**
- The instructor's **RunPod API key** — enter it in course settings → 관리 키 (management keys), test, save (stored encrypted; only the last 4 characters are shown).
- **Card balance (prepaid credit)** on that RunPod account — pod hours, disks and volumes are billed there.
- Internet — the student's browser connects straight to the pod address (`https://<pod id>-<port>.proxy.runpod.net`). Lab traffic does not pass through the instructor PC; the server only polls pod status once a minute.

**Images** (select box, tag pinned to `261108`; digests in [`docs/okf/operations.md`](docs/okf/operations.md))

| Label | Image | Contents |
|---|---|---|
| Jupyter + VS Code · CPU | `baem1n/lms-runpod-cpu-lab:261108` | JupyterLab (8888) and browser VS Code (code-server, 8080) in one pod, Korean language pack, Python extension, torch 2.11.0 CPU build (2.83 GB) |
| Jupyter + VS Code · GPU | `baem1n/lms-runpod-gpu-lab:261108` | same + torch CUDA 12.8, NVIDIA GPU (13 GB) |

The lab pane has **Jupyter / VS Code tabs** to switch between the two tools (a tool you opened keeps its state when you switch; the last one used is remembered in that browser). **No AI coding tools (Claude Code, Codex, ...) ship in the images**: a student who wants one installs it in the pod's terminal (the **Copy AI tools install command** button under the lab pane, or `curl -fsSL <server address>/lab/ai-tools.sh | bash` — it downloads from each provider's official address into `~/.local/bin`) and signs in with their **own account**. Sign-in data lives only inside the pod and disappears when it is stopped. Their usage and terms are between the student and the provider; AXLP and the operator neither provide nor pay for AI usage.

CPU images run as **Secure Cloud** CPU pods (2 vCPU). GPU images try the course's **GPU priority list** (picked from RunPod's list, NVIDIA only) top to bottom, falling through to the next GPU when one has no capacity; with "also try Community Cloud" on, the same list is tried again on Community Cloud after Secure Cloud is exhausted. GPU pods only land on hosts with CUDA 12.8+ drivers. Default disks: CPU 20 GB (also RunPod's maximum for these CPU pods), GPU 40 GB; network volumes start at 10 GB. AXLP uses RunPod's REST v2 API only. Image build sources are in [`deploy/runpod-images`](deploy/runpod-images/README.md). Hourly prices seen on 2026-12-29 (they change; the settings screen shows RunPod's current prices): CPU pod $0.06, RTX 4090 (Secure) $0.89.

**Pod addresses have no password (accepted risk).** The lab pane loads the pod address as is, with no token or password. **Anyone who has a pod's address can use that pod**, including reading its environment from a terminal: all course environment variables, the student's OpenRouter key and, with S3 persistence, that student's snapshot upload URL. The server hands the address only to the student and the course staff, but cannot stop it leaking through screen sharing or screenshots. So keep real secrets out of course environment variables, give student keys spending limits and revoke them afterwards. Pods (and their addresses) are deleted on stop, idle, max lifetime and removal from the course; an S3 upload URL is valid for that one student's snapshot only.

**Work persistence** — stopping a pod deletes it (a stopped pod still bills for its disk). Reopening creates a new pod and restores from:

| Mode | How | Pros | Cons |
|---|---|---|---|
| **S3** | per-student snapshot `<prefix (default axlp)>/<course id>/<student id>/workspace.tar.gz` in an S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, … on a public https endpoint). The pod only gets presigned URLs (7 days); the image uploads every 5 minutes and on shutdown and restores on start | not tied to a datacenter, so GPU capacity is easier to find; cheap storage | needs a separate storage account; files over 50 MB are not saved; changes in the last 5 minutes can be lost on a hard stop |
| **Network volume** | one RunPod network volume per student (default 10 GB), created on first open in the chosen datacenter and mounted at `/workspace` | no extra account, no file-size limit or upload delay | pods open **only in that datacenter** — no GPU capacity there means no pod; Secure Cloud only; volumes stay (and **bill monthly**) until the instructor deletes them |
| **None** | nothing is kept | no setup, cheapest | files are gone when the pod stops (stop, idle, stop-all, max lifetime) |

**Delivering materials and pyproject** — via S3 when S3 persistence is set; otherwise via a pod-only signed URL on the server's public https address (`AXLP_PUBLIC_URL`, 7 days, version-pinned); with neither (e.g. a plain-http LAN server) materials and pyproject cannot reach the pod and **only environment variables are sent** — the pod is on the internet and cannot reach the instructor PC's private address.

**Cost safeguards** (on by default): idle stop 30 min (Jupyter `last_activity` / code-server heartbeat polled every minute), course budget $50 (estimated from hourly price × uptime; new pods are blocked and staff alerted — RunPod's dashboard is the source of truth for billing), max 50 concurrent pods, max pod lifetime 8 h, self-start off (the instructor must press 실습 시작 before students can open). The server reconciles with RunPod on start and every 10 minutes using the pod-name prefix `axlp-<server id>-` and deletes pods it does not know about. Idle/max-lifetime stops do not run while the server is down — press 모두 종료 (stop all) before shutting it down.

**Seats view** — start lab, **start all** (pre-creates pods for roster accounts and joined PIN students, 4 at a time, with per-student results), **stop all**, and per-student state, GPU, cloud, uptime, estimated cost, open and stop.

**Schedules** — up to 20 one-off or weekly windows, all times **KST**, 12 h per window: start lab at the start time, stop all at the end. **Prewarm** runs start-all 10 minutes before the start (needs `AXLP_PUBLIC_URL` or a remembered origin; otherwise it only starts the lab and alerts). Missed starts/ends are applied when the server comes back inside/after a window.

**When a pod never becomes ready** — occasionally RunPod reports a pod as running while its web server never answers. If a pod is not ready within 6 min (CPU) or 15 min (GPU), the server deletes it and **redeploys once**; if that fails too it stops it and asks the student to reopen.

**Browsers** — the lab pane frames another site (`*.proxy.runpod.net`). Verified in Chromium; Safari and Firefox have not been checked yet ([`docs/runpod-manual-e2e.md`](docs/runpod-manual-e2e.md)).

## Data, backup, upgrade, uninstall

- Data lives in `~/axlp-data`: `axlp.db` (SQLite — accounts, courses, quizzes, annotations, audit records, …), `files/` (uploads, decks, practice-material bundles), `logs/` (server log), `secret` (session signing and secret-encryption key), `axlp.yaml`. Back up by copying the folder with the server stopped. **Losing `secret` makes the encrypted course environment variables and OpenRouter keys unrecoverable** (if you set `AXLP_SECRET`, keep that value).
- Upgrade by running the same line with the new version number; migrations run forward-only on start (keep a backup).
- Uninstall: stop the server, delete the data folder, run `uv cache clean`. On student PCs delete `~/.axlp/` and `~/axlp/` (work folders incl. course `.env`, materials, course venvs and the client log). Revoke OpenRouter student keys in course settings so they stop working on OpenRouter's side too. If you used RunPod labs, stop all pods and press 수강생 볼륨 모두 지우기 (delete all student volumes) **before** deleting the data folder (afterwards, delete `axlp-` pods and volumes in the RunPod console); delete S3 snapshots under `<prefix>/<course id>/` in the bucket yourself.

## Logs and audit records

- **Server log**: `<data folder>/logs/axlp.log` — one JSON object per line (time, level, message, request id), rotated at 10 MB keeping 5 files (`AXLP_LOG_LEVEL`=`debug|info|warn|error`, `AXLP_LOG_MAX_BYTES`, `AXLP_LOG_FILES`). Access lines carry path, status and client IP only (no query string); passwords, tokens, keys and setup-code shapes are written as `[가림]` (redacted). The `x-request-id` response header finds one request's lines. The startup banner goes to the terminal only.
- **Audit records**: table `audit_events` — sign-ins, first setup, course settings changes (changed field names only, no values), roster, files, decks, quiz publishing, seating, seat revocation, an instructor opening a lab, and more. Instructors see them under course settings → 감사 기록 (CSV export), the server owner (first instructor) at `/admin/audit`, students under "내 실습 칸을 연 기록" in the learning view. They cannot be edited or deleted in the app; records older than `audit.retention_days` in `axlp.yaml` (default 365) are deleted by the server.
- **Student client log**: `~/axlp/.logs/client.log` (2 MB × 3, seat token and `.env` values redacted).

## Troubleshooting student connections

| Symptom | Check |
|---|---|
| Address does not open | Same Wi-Fi? Address typed exactly, including `http://`? |
| Same Wi-Fi but still blocked | Guest Wi-Fi / AP (client) isolation blocks device-to-device traffic |
| Works only on the instructor PC | Firewall prompt allowed (macOS "Allow incoming connections", Windows "Allow access" on private and public networks)? |
| Worked yesterday, not today | The instructor PC's IP may have changed — restart and share the new banner |
| Server fails with a port error | Port in use — free it or use `server --port 4000` |

## Security notes

- **The classroom LAN mode is plain HTTP.** Anyone on the same Wi-Fi can sniff the instructor session cookie, lab cookies and seat tokens, or tamper with the `/join` script. Use a trusted, isolated network, or run behind an HTTPS reverse proxy (`AXLP_PUBLIC_URL`).
- **Instructors and assistants can open a student's lab environment**, which is equivalent to running code and a terminal under that student's OS account. Tell students beforehand.
- **RunPod lab pods have no password.** Anyone with a pod address can use the pod and read its environment (course environment variables, student keys, S3 upload URL) — an accepted risk, see [RunPod labs](#runpod-labs). Student work and environment values go to RunPod (and to the S3 bucket with S3 persistence).
- **Consent for students under 14 is the operator's responsibility.** `legal.min_age` in `axlp.yaml` only adds an age check to self-signup screens; roster accounts and PIN entry are not covered.
- Report vulnerabilities via [SECURITY.md](SECURITY.md).

## Configuration

`axlp.yaml` in the data folder (commented template created on first run, see [`axlp.example.yaml`](axlp.example.yaml)) and environment variables ([`.env.example`](.env.example)); environment variables win. External login: [`docs/oss-external-login.md`](docs/oss-external-login.md). Reverse proxy and lab origins: [`docs/okf/operations.md`](docs/okf/operations.md).

## Docker

```bash
docker compose -f deploy/compose.yml up -d --build
```

The image is built locally from [`deploy/Dockerfile`](deploy/Dockerfile); no prebuilt public image is published yet. See the comments in [`deploy/compose.yml`](deploy/compose.yml) for lab ports and the LAN address.

## License

[Apache License 2.0](LICENSE) — Copyright 2026 주식회사 똑똑한청년들 (DDOK Inc.). See [`NOTICE`](NOTICE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Development setup: [CONTRIBUTING.md](CONTRIBUTING.md). Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
