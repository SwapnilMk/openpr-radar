import type {
  IssueFeatureSnapshot,
  LearnedWeights,
  LearnerState,
  RepoAnalysis,
  TrackedPrStatus,
  WatchlistConfig,
} from "./types.js";

export const DEFAULT_WEIGHTS: LearnedWeights = {
  base: 40,
  bugLabel: 20,
  goodFirstIssue: 15,
  maintainerConfirmed: 15,
  reproHints: 15,
  keywordPerMatch: 5,
  freshIssue: 5,
  highCommentsPenalty: -15,
  claimCommentPenalty: -25,
};

const WEIGHT_BOUNDS: Record<keyof LearnedWeights, [number, number]> = {
  base: [30, 50],
  bugLabel: [10, 30],
  goodFirstIssue: [5, 25],
  maintainerConfirmed: [5, 25],
  reproHints: [5, 25],
  keywordPerMatch: [2, 10],
  freshIssue: [0, 12],
  highCommentsPenalty: [-25, -5],
  claimCommentPenalty: [-35, -10],
};

const MIN_ATTRIBUTED_FOR_TUNING = 3;

function clampWeight(key: keyof LearnedWeights, value: number): number {
  const [min, max] = WEIGHT_BOUNDS[key];
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function createInitialLearnerState(): LearnerState {
  return {
    version: 1,
    weights: { ...DEFAULT_WEIGHTS },
    repoOutcomes: {},
    processedPrOutcomes: {},
    health: {
      totalAlerted: 0,
      totalMergedPrs: 0,
      totalClosedPrs: 0,
      attributedOutcomes: 0,
      lastLearnedAt: "",
    },
  };
}

export function normalizeLearnerState(
  raw: Partial<LearnerState> | null | undefined,
): LearnerState {
  const base = createInitialLearnerState();
  if (!raw) return base;
  return {
    version: raw.version ?? 1,
    weights: { ...base.weights, ...(raw.weights ?? {}) },
    repoOutcomes: raw.repoOutcomes ?? {},
    processedPrOutcomes: raw.processedPrOutcomes ?? {},
    health: { ...base.health, ...(raw.health ?? {}) },
  };
}

function applySignalDelta(
  weights: LearnedWeights,
  snapshot: IssueFeatureSnapshot,
  delta: number,
): void {
  if (snapshot.labels.some((l) => /bug/i.test(l))) {
    weights.bugLabel = clampWeight("bugLabel", weights.bugLabel + delta);
  }
  if (snapshot.labels.some((l) => /good first issue|help wanted/i.test(l))) {
    weights.goodFirstIssue = clampWeight(
      "goodFirstIssue",
      weights.goodFirstIssue + delta,
    );
  }
  if (snapshot.maintainerConfirmed) {
    weights.maintainerConfirmed = clampWeight(
      "maintainerConfirmed",
      weights.maintainerConfirmed + delta,
    );
  }
  if (snapshot.hasReproHints) {
    weights.reproHints = clampWeight("reproHints", weights.reproHints + delta);
  }
  if (snapshot.keywordMatches.length > 0) {
    weights.keywordPerMatch = clampWeight(
      "keywordPerMatch",
      weights.keywordPerMatch + (delta > 0 ? 1 : -1),
    );
  }
}

/**
 * Update repo outcome stats and bounded issue-scoring weights from resolved PRs.
 */
export function updateLearnerFromPrs(
  state: LearnerState,
  trackedPrs: TrackedPrStatus[],
  issueSnapshots: Record<string, IssueFeatureSnapshot>,
  nowIso = new Date().toISOString(),
): { updatedCount: number; attributedCount: number } {
  let updatedCount = 0;
  let attributedCount = 0;

  for (const pr of trackedPrs) {
    if (pr.state !== "MERGED" && pr.state !== "CLOSED") continue;
    const prKey = `${pr.repo}#${pr.number}`;
    if (state.processedPrOutcomes[prKey] === pr.state) continue;

    state.processedPrOutcomes[prKey] = pr.state;
    updatedCount += 1;

    const repoStats = state.repoOutcomes[pr.repo] ?? { merged: 0, closed: 0 };
    if (pr.state === "MERGED") {
      repoStats.merged += 1;
      state.health.totalMergedPrs += 1;
    } else {
      repoStats.closed += 1;
      state.health.totalClosedPrs += 1;
    }
    state.repoOutcomes[pr.repo] = repoStats;

    const linkedNums = pr.closingIssueNumbers ?? [];
    for (const issueNum of linkedNums) {
      const snap = issueSnapshots[`${pr.repo}#${issueNum}`];
      if (!snap) continue;
      state.health.attributedOutcomes += 1;
      attributedCount += 1;
      if (state.health.attributedOutcomes >= MIN_ATTRIBUTED_FOR_TUNING) {
        applySignalDelta(state.weights, snap, pr.state === "MERGED" ? 2 : -2);
      }
    }
  }

  if (updatedCount > 0) {
    state.health.lastLearnedAt = nowIso;
  }

  return { updatedCount, attributedCount };
}

/**
 * Compute a bounded (-15 to +15) personal track-record adjustment for a repo.
 */
export function getRepoPersonalAdjustment(
  state: LearnerState,
  repo: string,
): number {
  const stats = state.repoOutcomes[repo];
  if (!stats) return 0;
  const total = stats.merged + stats.closed;
  if (total === 0) return 0;
  if (total === 1) return stats.merged === 1 ? 5 : -5;
  const rate = stats.merged / total;
  return Math.max(-15, Math.min(15, Math.round((rate - 0.5) * 30)));
}

/**
 * Auto-prune repos that stay BLOCKED (2 runs) or below minRepoScore (5 runs),
 * while preserving any repos listed in pinnedRepos.
 */
export function evaluateWatchlistPruning(input: {
  watchlist: WatchlistConfig;
  analyses: Record<string, RepoAnalysis>;
  consecutiveLowRuns: Record<string, number>;
}): {
  keptRepos: string[];
  prunedRepos: Array<{ repo: string; reason: string }>;
  consecutiveLowRuns: Record<string, number>;
} {
  const pinned = new Set(input.watchlist.pinnedRepos ?? []);
  const nextCounts: Record<string, number> = { ...input.consecutiveLowRuns };
  const keptRepos: string[] = [];
  const prunedRepos: Array<{ repo: string; reason: string }> = [];

  for (const repo of input.watchlist.repos) {
    const analysis = input.analyses[repo];
    if (!analysis || pinned.has(repo)) {
      if (analysis && analysis.externalPrsAllowed && analysis.score >= input.watchlist.minRepoScore) {
        nextCounts[repo] = 0;
      }
      keptRepos.push(repo);
      continue;
    }

    if (!analysis.externalPrsAllowed) {
      const count = (nextCounts[repo] ?? 0) + 1;
      nextCounts[repo] = count;
      if (count >= 2) {
        prunedRepos.push({
          repo,
          reason: analysis.blockReason ?? "Blocked for 2 consecutive runs",
        });
        continue;
      }
    } else if (analysis.score < input.watchlist.minRepoScore) {
      const count = (nextCounts[repo] ?? 0) + 1;
      nextCounts[repo] = count;
      if (count >= 5) {
        prunedRepos.push({
          repo,
          reason: `Score ${analysis.score} < ${input.watchlist.minRepoScore} for 5 consecutive runs`,
        });
        continue;
      }
    } else {
      nextCounts[repo] = 0;
    }

    keptRepos.push(repo);
  }

  return { keptRepos, prunedRepos, consecutiveLowRuns: nextCounts };
}
