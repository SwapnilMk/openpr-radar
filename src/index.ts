import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { analyzeReposBatched, discoverRepos } from "./analyzer.js";
import {
  fetchIssueBrief,
  parseIssueRef,
  prepareIssueBranch,
} from "./claim.js";
import {
  buildContributionsMarkdown,
  buildDashboardMarkdown,
} from "./dashboard.js";
import {
  createInitialLearnerState,
  evaluateWatchlistPruning,
  getRepoPersonalAdjustment,
  normalizeLearnerState,
  updateLearnerFromPrs,
} from "./learner.js";
import { formatDigestMessage, sendDigestNotification } from "./notify.js";
import type {
  IssueCandidate,
  IssueFeatureSnapshot,
  LearnerState,
  RepoAnalysis,
  SeenState,
  TrackedPrStatus,
  WatchlistConfig,
} from "./types.js";
import {
  fetchUnclaimedIssuesBatched,
  fetchUserTrackedPrs,
  getPrActionNeeded,
} from "./watcher.js";

const ROOT = process.cwd();
const WATCHLIST_PATH = resolve(ROOT, "watchlist.json");
const STATE_DIR = resolve(ROOT, "state");
const SEEN_PATH = resolve(STATE_DIR, "seen.json");
const WEIGHTS_PATH = resolve(STATE_DIR, "weights.json");
const DASHBOARD_PATH = resolve(ROOT, "DASHBOARD.md");

function loadDotEnvIfPresent(): void {
  for (const file of [".env.local", ".env"]) {
    const full = resolve(ROOT, file);
    if (!existsSync(full)) continue;
    const lines = readFileSync(full, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim();
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

function loadState(): SeenState {
  if (!existsSync(SEEN_PATH)) {
    return {
      seenIssueKeys: [],
      trackedPrSignatures: {},
      lastRunAt: "",
      repoAnalyses: {},
      issueSnapshots: {},
      consecutiveLowRepoRuns: {},
    };
  }
  const parsed = JSON.parse(readFileSync(SEEN_PATH, "utf8")) as Partial<SeenState>;
  return {
    seenIssueKeys: parsed.seenIssueKeys ?? [],
    trackedPrSignatures: parsed.trackedPrSignatures ?? {},
    lastRunAt: parsed.lastRunAt ?? "",
    repoAnalyses: parsed.repoAnalyses ?? {},
    issueSnapshots: parsed.issueSnapshots ?? {},
    consecutiveLowRepoRuns: parsed.consecutiveLowRepoRuns ?? {},
  };
}

function saveState(state: SeenState): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(SEEN_PATH, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function loadLearnerState(): LearnerState {
  if (!existsSync(WEIGHTS_PATH)) {
    return createInitialLearnerState();
  }
  const parsed = JSON.parse(
    readFileSync(WEIGHTS_PATH, "utf8"),
  ) as Partial<LearnerState>;
  return normalizeLearnerState(parsed);
}

function saveLearnerState(learner: LearnerState): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(WEIGHTS_PATH, JSON.stringify(learner, null, 2) + "\n", "utf8");
}

export function isCreatedWithinHours(
  isoDate: string,
  hours: number,
  nowMs = Date.now(),
): boolean {
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return false;
  return ts >= nowMs - hours * 3_600_000;
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();

  const rawArgs = process.argv.slice(2);
  const claimIdx = rawArgs.indexOf("--claim");
  if (claimIdx !== -1) {
    const issueRef = rawArgs[claimIdx + 1];
    if (!issueRef) {
      console.error("Usage: npm run claim -- <owner/repo#number>");
      process.exit(1);
    }
    const watchlist = JSON.parse(
      readFileSync(WATCHLIST_PATH, "utf8"),
    ) as WatchlistConfig;
    const { repoDir, branch, installCommand, testCommands } = prepareIssueBranch(
      issueRef,
      dirname(ROOT),
      watchlist.githubUsername,
    );
    console.log(`\nReady in ${repoDir} on branch ${branch}`);
    console.log(`Install: ${installCommand}`);
    if (testCommands.length > 0) {
      console.log(`Verify:  ${testCommands.join(" | ")}`);
    }
    const tokenForBrief = process.env.GITHUB_TOKEN?.trim();
    if (tokenForBrief) {
      try {
        const { owner, name, number } = parseIssueRef(issueRef);
        const brief = await fetchIssueBrief(owner, name, number, tokenForBrief);
        if (brief) {
          console.log(`\nIssue:   ${brief.title} (${brief.url})`);
          if (brief.labels.length > 0) {
            console.log(`Labels:  ${brief.labels.join(", ")}`);
          }
          const preview = brief.body.trim().slice(0, 600);
          if (preview) {
            console.log(`\n${preview}${brief.body.length > 600 ? "\n..." : ""}`);
          }
        }
      } catch {
        // non-fatal if brief fetch fails
      }
    }
    return;
  }

  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    console.error("Missing GITHUB_TOKEN. Set it in .env or environment.");
    process.exit(1);
  }

  const args = new Set(process.argv.slice(2));
  const hasExplicit =
    args.has("--analyze") ||
    args.has("--watch") ||
    args.has("--discover") ||
    args.has("--track-prs");
  const runDiscover = args.has("--discover");
  const runAnalyze = args.has("--analyze") || !hasExplicit;
  const runWatch = args.has("--watch") || !hasExplicit;
  const runTrackPrs = args.has("--track-prs") || !hasExplicit;
  const seedOnly = args.has("--seed");
  const dryRun = args.has("--dry-run");

  const watchlist = JSON.parse(
    readFileSync(WATCHLIST_PATH, "utf8"),
  ) as WatchlistConfig;
  const state = loadState();
  const learner = loadLearnerState();
  const isFirstRun = state.seenIssueKeys.length === 0;
  let prunedRepos: Array<{ repo: string; reason: string }> = [];

  if (runDiscover && watchlist.discover) {
    console.log(`\nDiscovering active repos: "${watchlist.discover.query}"...`);
    const discovered = await discoverRepos(
      watchlist.discover.query,
      watchlist.discover.maxRepos,
      token,
      watchlist.keywords,
    );
    const existingSet = new Set(watchlist.repos);
    const candidates = discovered.filter((r) => {
      if (existingSet.has(r)) return false;
      const cached = state.repoAnalyses[r];
      return !cached || cached.externalPrsAllowed;
    });
    if (candidates.length > 0) {
      const analyses = await analyzeReposBatched(candidates, token);
      for (const a of analyses) {
        state.repoAnalyses[a.repo] = a;
        if (
          a.externalPrsAllowed &&
          a.score >= 70 &&
          watchlist.repos.length < watchlist.discover.maxWatchlistSize
        ) {
          watchlist.repos.push(a.repo);
          console.log(`+ Added ${a.repo} (${a.score}/100 ${a.verdict})`);
        }
      }
      if (!dryRun) {
        writeFileSync(
          WATCHLIST_PATH,
          JSON.stringify(watchlist, null, 2) + "\n",
          "utf8",
        );
      }
    }
  }

  if (runAnalyze) {
    console.log(`\nAnalyzing ${watchlist.repos.length} wishlisted repos...\n`);
    const analyses = await analyzeReposBatched(watchlist.repos, token);
    for (const a of analyses) {
      state.repoAnalyses[a.repo] = a;
    }

    analyses.sort((a, b) => b.score - a.score);
    for (const r of analyses) {
      const rate = `${Math.round(r.externalMergeRate * 100)}%`;
      const median =
        r.medianMergeHours !== null ? `${r.medianMergeHours}h` : "n/a";
      const note = r.blockReason ? ` (${r.blockReason})` : "";
      console.log(
        `[${r.verdict.padEnd(7)}] ${String(r.score).padStart(3)}/100 | ${r.repo.padEnd(26)} | 14d ext merged: ${r.externalMerged14d}/${r.externalClosed14d} (${rate}) | median: ${median}${note}`,
      );
    }

    const pruning = evaluateWatchlistPruning({
      watchlist,
      analyses: state.repoAnalyses,
      consecutiveLowRuns: state.consecutiveLowRepoRuns ?? {},
    });
    state.consecutiveLowRepoRuns = pruning.consecutiveLowRuns;
    prunedRepos = pruning.prunedRepos;
    if (prunedRepos.length > 0) {
      watchlist.repos = pruning.keptRepos;
      for (const p of prunedRepos) {
        console.log(`- Pruned ${p.repo} (${p.reason})`);
      }
      if (!dryRun) {
        writeFileSync(
          WATCHLIST_PATH,
          JSON.stringify(watchlist, null, 2) + "\n",
          "utf8",
        );
      }
    }
  }

  let latestCandidates: IssueCandidate[] = [];
  const notifyIssues: IssueCandidate[] = [];

  if (runWatch) {
    const eligibleRepos = watchlist.repos.filter((repo) => {
      const analysis = state.repoAnalyses[repo];
      if (!analysis) return true;
      const adjustedScore =
        analysis.score + getRepoPersonalAdjustment(learner, repo);
      return (
        analysis.externalPrsAllowed && adjustedScore >= watchlist.minRepoScore
      );
    });

    console.log(
      `\nScanning ${eligibleRepos.length} eligible repos for unclaimed issues...\n`,
    );

    latestCandidates = await fetchUnclaimedIssuesBatched(
      eligibleRepos,
      watchlist.keywords,
      token,
      learner.weights,
    );

    const seenSet = new Set(state.seenIssueKeys);
    const snapshots: Record<string, IssueFeatureSnapshot> = {
      ...(state.issueSnapshots ?? {}),
    };
    const nowSnapIso = new Date().toISOString();

    for (const issue of latestCandidates) {
      const key = `${issue.repo}#${issue.number}`;
      if (!seenSet.has(key)) {
        seenSet.add(key);
        if (!seedOnly && (!isFirstRun || isCreatedWithinHours(issue.createdAt, 24))) {
          notifyIssues.push(issue);
          snapshots[key] = {
            repo: issue.repo,
            number: issue.number,
            labels: issue.labels,
            maintainerConfirmed: issue.maintainerConfirmed,
            hasReproHints: issue.hasReproHints,
            keywordMatches: issue.keywordMatches,
            commentsCount: issue.commentsCount,
            hasClaimComment: issue.hasClaimComment,
            alertedAt: nowSnapIso,
          };
          learner.health.totalAlerted += 1;
        }
      }
    }
    state.seenIssueKeys = Array.from(seenSet).slice(-2000);
    const snapshotEntries = Object.entries(snapshots).slice(-500);
    state.issueSnapshots = Object.fromEntries(snapshotEntries);

    if (notifyIssues.length === 0) {
      console.log(
        isFirstRun
          ? `Seeded ${latestCandidates.length} existing issues (no <24h new issues to alert).`
          : "No new unclaimed issues found.",
      );
    } else {
      console.log(`Found ${notifyIssues.length} new unclaimed issue(s):\n`);
      for (const issue of notifyIssues) {
        console.log(
          `- [${issue.winnabilityScore}/100] ${issue.repo}#${issue.number}: ${issue.title}\n  ${issue.url}`,
        );
      }
    }
  }

  let trackedPrs: TrackedPrStatus[] = [];
  const prUpdates: TrackedPrStatus[] = [];
  let actionablePrs: TrackedPrStatus[] = [];

  if (runTrackPrs && watchlist.githubUsername) {
    trackedPrs = await fetchUserTrackedPrs(watchlist.githubUsername, token);
    actionablePrs = trackedPrs.filter((pr) => getPrActionNeeded(pr) !== null);
    for (const pr of trackedPrs) {
      const key = `${pr.repo}#${pr.number}`;
      const sig = `${pr.state}|${pr.reviewDecision ?? ""}|${pr.commentsCount}`;
      const prev = state.trackedPrSignatures[key];
      if (prev && prev !== sig && !seedOnly) {
        prUpdates.push(pr);
      }
      state.trackedPrSignatures[key] = sig;
    }
    if (prUpdates.length > 0) {
      console.log(`\n${prUpdates.length} PR status update(s) detected.`);
    }
    if (actionablePrs.length > 0) {
      console.log(
        `Actionable PRs (${actionablePrs.length}): ${actionablePrs.map((p) => `${p.repo}#${p.number} [${getPrActionNeeded(p)}]`).join(", ")}`,
      );
    }

    const learned = updateLearnerFromPrs(
      learner,
      trackedPrs,
      state.issueSnapshots ?? {},
    );
    if (learned.updatedCount > 0) {
      console.log(
        `Learned from ${learned.updatedCount} resolved PR(s) (${learned.attributedCount} linked to alerted issues).`,
      );
    }
  }

  if (!seedOnly && (notifyIssues.length > 0 || prUpdates.length > 0)) {
    if (dryRun) {
      console.log(
        "\n[dry-run] Digest preview:\n\n" +
          formatDigestMessage({
            issues: notifyIssues,
            prUpdates,
            actionablePrs,
            analyses: state.repoAnalyses,
          }),
      );
    } else {
      await sendDigestNotification({
        issues: notifyIssues,
        prUpdates,
        actionablePrs,
        analyses: state.repoAnalyses,
      });
    }
  }

  if (dryRun) {
    console.log("\n[dry-run] Skipping state, dashboard, and contributions writes.");
    return;
  }

  const nowIso = new Date().toISOString();
  state.lastRunAt = nowIso;
  saveState(state);
  saveLearnerState(learner);

  const dashboardMd = buildDashboardMarkdown({
    updatedAt: nowIso,
    analyses: Object.values(state.repoAnalyses) as RepoAnalysis[],
    issues: latestCandidates,
    trackedPrs,
    learner,
    prunedRepos,
  });
  writeFileSync(DASHBOARD_PATH, dashboardMd, "utf8");

  if (trackedPrs.length > 0) {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(
      resolve(STATE_DIR, "contributions.json"),
      JSON.stringify(trackedPrs, null, 2) + "\n",
      "utf8",
    );
    writeFileSync(
      resolve(STATE_DIR, "contributions.md"),
      buildContributionsMarkdown(trackedPrs),
      "utf8",
    );
  }
}

const isEntry =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()!);
if (isEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
