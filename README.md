# OpenPR Radar

A **$0-cost, zero-AI** GitHub repository mergeability analyzer, hidden-PR detector, and real-time issue watcher built to help you land open-source PRs faster.

---

## Why OpenPR Radar Beats Other Issue Finders

Most open-source issue finders only search for `good first issue` labels or run once a week—which means you still waste hours on repos that paused external PRs or issues that already have competing PRs.

| Feature | GitHub Label Search | Weekly Issue Digests (`oss-scout`, `CodeTriage`) | **OpenPR Radar** |
| :--- | :--- | :--- | :--- |
| **Alert Speed** | Manual | Weekly / daily digest | **Every 15 minutes** via Discord or Telegram |
| **14-Day External Merge Gate** | No | Checks stars/commits only | **Scores 14-day non-maintainer merge rate + median hours to merge** |
| **Paused-PR Auto-Block** | No | Partial / blocklist | **Scans `CONTRIBUTING.md`** to auto-block repos that paused external PRs |
| **Hidden-PR Detection** | `linked:pr` only | Closing refs only | **Scans open PR titles & branch names** (`#123`, `fix/123`) to catch unlinked PRs |
| **Maintainer Confirmation** | No | No | **Boosts issues where `OWNER`/`MEMBER`/`COLLABORATOR` replied** |
| **Instant Local Setup** | No | No | **`--claim` clones, branches, and prints exact `test`/`lint` commands** |
| **Your PR & Profile Loop** | No | No | **Tracks your open PRs** and exports `state/contributions.md` for your GitHub Profile |
| **Cost & AI Dependency** | Free | Free (some use LLMs) | **$0 forever, 100% deterministic TypeScript (zero AI)** |

---

## Features

- **14-Day External Merge-Rate Analyzer (`--analyze`)**: Reads `CONTRIBUTING.md` and the last 25 closed/merged PRs per repo, scoring each repo `0–100` (`HIGH`, `MEDIUM`, `LOW`, or `BLOCKED`).
- **Hidden-PR & Claim Scan (`--watch`)**: Batches 8 repos per GraphQL call, skips any issue with open linked PRs, assignees, claim comments, or matching open PR titles/branches.
- **One-Command Claim + Test Detector (`--claim`)**: Clones/branches into `fix/<repo>-<number>` and inspects `package.json` + lockfiles (`pnpm`, `yarn`, `bun`, `npm`) to print exact `install` and `test`/`lint` commands.
- **Your PR Tracker & Profile Export (`--track-prs`)**: Alerts on review decisions, new comments, or merges on your own PRs and exports `state/contributions.md` + `state/contributions.json`.
- **Live Scoreboard (`DASHBOARD.md`)**: Auto-generated Markdown table of repo merge scores, tracked PRs, and top unclaimed issues.

---

## Commands

```bash
npm install
cp .env.example .env   # add GITHUB_TOKEN and DISCORD_WEBHOOK_URL / TELEGRAM_*

npm run analyze        # Score all repos in watchlist.json and update DASHBOARD.md
npm run watch          # Scan for unclaimed 0-PR issues and send push alerts
npm run claim -- TanStack/table#6742   # Clone/branch + detect test commands
npm test               # Build TypeScript and run unit tests
```

*(On Windows PowerShell if `.ps1` scripts are restricted, use `npm.cmd` instead of `npm`.)*

---

## Free 24/7 Cloud Setup (GitHub Actions)

1. Push `openpr-radar` to a **public** GitHub repository (unlimited free Actions minutes).
2. Add your notification secret in **Settings → Secrets and variables → Actions**:
   - `DISCORD_WEBHOOK_URL`, **or**
   - `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (or both).
   *(Actions provides `GITHUB_TOKEN` automatically.)*
3. Enable workflows in the **Actions** tab. `.github/workflows/radar.yml` runs every 15 minutes and auto-commits `DASHBOARD.md`, `state/seen.json`, and `state/contributions.md`.

---

## License

[MIT](./LICENSE)
