# LastWatch

Overnight repository maintenance crew built on **Omega** (Future AGI), **Tirion** (Sonar), and **SonarQube Cloud**.

You go to sleep. LastWatch checks one repository on a fixed budget, isolates flaky tests and actionable SonarQube issues / non-breaking dependency vulnerabilities, hands every code change to headless **Tirion** inside an isolated git worktree, and opens a draft PR only when **repeated isolated tests pass** and the **SonarQube quality gate stays green**. Anything unsafe, flaky, or over budget is reverted and documented honestly in the morning handover.

## Architecture

```text
  Scout ──► Triage ──► Mechanic (Tirion CLI) ──► Gatekeeper ──► Steward
    │          │              │                      │             │
    │          │       git worktree +          N× test runs +   draft PR /
    │          │     Omega SubagentSupervisor  policy checks +  revert +
    │          │       (tirion --prompt)      SonarQube gate    Morning Report
    ▼          ▼              ▼                      ▼             ▼
  runs/<shiftId>/state.json (atomic) · events.jsonl · checkpoints/<item>.json
```

### Roles

| Role | Responsibility |
|---|---|
| `Scout` | Runs repeated test rounds to statistically score flaky tests, fetches unresolved issues from SonarQube Cloud, and checks non-breaking `npm audit` findings. |
| `Triage` | Ranks items by severity/risk within shift budget and skips items covered by `ShiftMemory` cooldowns so rejected fixes are not retried blindly. |
| `Mechanic` | Creates an isolated git worktree per item and invokes headless `tirion --prompt ... --format result-json` through Omega's `SubagentSupervisor` and `LocalSandbox`. Retries transient `connection_lost` (`exit 75`) errors with backoff. |
| `Gatekeeper` | Rejects diffs that exceed line/file budgets, touch protected files (`sonar-project.properties`, `.github/workflows/`, `.env`, `LICENSE`), introduce secrets, add `NOSONAR` / `eslint-disable` / `@ts-ignore`, or skip tests (`.skip` / `.only`). Runs repeated isolated tests and verifies the SonarQube Cloud quality gate. |
| `Steward` | Commits verified fixes onto a `lastwatch/*` branch (never `main`), opens a draft PR when configured, safely reverts failures, updates `ShiftMemory`, and emits the morning handover (`MORNING_REPORT.md`, `morning-report.html`, `webhook-payload.json`). |

## Crash Recovery ("Pull the Plug")

Every item runs as a checkpointed Omega workflow (`AgentWorkflowRunner` + `defineWorkflow`). Checkpoints are written atomically to `runs/<shiftId>/checkpoints/<itemId>.json`, shift state is written via temp-file rename to `runs/<shiftId>/state.json`, and every transition is appended to `runs/<shiftId>/events.jsonl`.

If the process is killed mid-shift:

```bash
npm run resume
```

LastWatch loads the latest checkpoint, logs a `shift.resumed` event with a `ShiftCrashRecord`, skips completed steps in `state.journal`, and finishes the remaining work without repeating completed items.

## Requirements

- **Node.js** `>= 22.18.0`
- **Git** (with worktree support)
- **Tirion CLI** ([tirioncode.com/docs](https://www.tirioncode.com/docs/)) configured with a model provider or local model (Ollama / LM Studio)
- **SonarQube Cloud** project (free for public GitHub repositories) for live issue discovery and quality-gate verification

## Quick Start

```bash
git clone <your-repo-url>
cd lastwatch
npm install
cp .env.example .env
cp lastwatch.config.example.json lastwatch.config.json
```

Fill in `.env` (never commit it) and edit `lastwatch.config.json` to point `target.repoPath` at the repository you want LastWatch to maintain overnight.

Check local readiness:

```bash
npm run doctor
```

Start an overnight shift (default: 8 hours, 20-minute cycle interval, local-only safe mode until `policy.openPullRequests` is set to `true`):

```bash
npm run shift -- --config lastwatch.config.json
```

Resume an interrupted shift:

```bash
npm run resume
```

Inspect status or regenerate the morning handover report:

```bash
npm run status
npm run report
```

## Verification

```bash
npm run typecheck
npm run build
npm test
npm run test:crash-recovery
```

`npm run test:crash-recovery` spawns a separate Node.js child process running a real shift against a temporary git repository, sends `SIGKILL` mid-flight while item #2 is running, restarts from the saved checkpoint, and asserts that item #1 ran exactly once and that the morning report documents the recovery.

## Run Logs

Unattended shift logs (6+ continuous hours) are committed under `runs/<shiftId>/events.jsonl` alongside the generated handover in `runs/latest-report/`.

## Safety Defaults

- Never pushes directly to `main`.
- Draft PRs are opt-in (`policy.openPullRequests: false` by default).
- Every patch is checked for size limits, protected files, suppressions (`NOSONAR`, `eslint-disable`, `@ts-ignore`), skipped tests (`.skip`, `.only`), and common secret patterns before verification runs.
- Unverified or failed attempts are hard-reset and recorded in `ShiftMemory`.

## AI Tools Disclosure

Built for the **WeMakeDevs Night Shift Hackathon** (December 2026) using **Tirion** (Sonar) and **Omega** (Future AGI).

- **Tirion** is the coding agent used both during development and inside LastWatch's `Mechanic` role via headless `tirion --prompt`.
- **Antigravity** was also used as a secondary assistant for hackathon planning, initial TypeScript scaffolding, and documentation review.

## License

MIT — see [LICENSE](LICENSE).
