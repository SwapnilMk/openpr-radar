import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDiscoveryQueries,
  detectContributingBlock,
  scoreRepoAnalysis,
} from "../src/analyzer.js";
import { detectTestCommands, parseIssueRef } from "../src/claim.js";
import {
  buildContributionsMarkdown,
  buildDashboardMarkdown,
} from "../src/dashboard.js";
import { chunkArray, githubGraphQL } from "../src/github.js";
import { isCreatedWithinHours } from "../src/index.js";
import {
  createInitialLearnerState,
  evaluateWatchlistPruning,
  getRepoPersonalAdjustment,
  updateLearnerFromPrs,
} from "../src/learner.js";
import {
  formatDigestMessage,
  truncateAtLineBoundary,
} from "../src/notify.js";
import {
  extractReferencedIssueNumbers,
  getPrActionNeeded,
  scoreIssueCandidate,
} from "../src/watcher.js";

describe("detectContributingBlock", () => {
  it("flags repos that paused external pull requests", () => {
    assert.ok(
      detectContributingBlock(
        "We are no longer accepting external pull requests.",
      ),
    );
    assert.ok(
      detectContributingBlock(
        "Pull requests are limited to collaborators on this repo.",
      ),
    );
    assert.equal(
      detectContributingBlock("Welcome! Please open a PR for any bug fix."),
      null,
    );
  });
});

describe("scoreRepoAnalysis", () => {
  it("marks blocked repos as BLOCKED with score 0", () => {
    const result = scoreRepoAnalysis({
      repo: "example/blocked",
      stars: 10000,
      archived: false,
      contributingText: "We are no longer accepting external pull requests.",
      recentPrs: [],
    });
    assert.equal(result.verdict, "BLOCKED");
    assert.equal(result.score, 0);
    assert.equal(result.externalPrsAllowed, false);
  });

  it("scores active external-merging repos HIGH", () => {
    const now = Date.parse("2026-12-28T00:00:00Z");
    const result = scoreRepoAnalysis({
      repo: "TanStack/query",
      stars: 50000,
      archived: false,
      contributingText: "PRs welcome!",
      nowMs: now,
      recentPrs: Array.from({ length: 6 }, (_, i) => ({
        number: i + 1,
        merged: true,
        createdAt: "2026-12-26T00:00:00Z",
        mergedAt: "2026-12-26T12:00:00Z",
        authorAssociation: "CONTRIBUTOR",
        isBot: false,
      })),
    });
    assert.equal(result.verdict, "HIGH");
    assert.ok(result.score >= 70);
  });
});

describe("scoreIssueCandidate", () => {
  it("scores unclaimed bug with repro steps highly and zeroes out claimed ones", () => {
    const good = scoreIssueCandidate({
      title: "RangeError in TypeScript pagination",
      body: "Steps to reproduce: ```ts\ntable.getPageOptions()\n```",
      labels: ["bug", "good first issue"],
      openLinkedPrs: 0,
      assigneesCount: 0,
      hasClaimComment: false,
      maintainerConfirmed: true,
      keywords: ["typescript"],
    });
    assert.ok(good.winnabilityScore >= 95);

    const claimed = scoreIssueCandidate({
      title: "RangeError",
      body: "repro",
      labels: ["bug"],
      openLinkedPrs: 1,
      assigneesCount: 0,
      hasClaimComment: false,
      keywords: [],
    });
    assert.equal(claimed.winnabilityScore, 0);

    const locked = scoreIssueCandidate({
      title: "RangeError",
      body: "repro",
      labels: ["bug"],
      openLinkedPrs: 0,
      assigneesCount: 0,
      hasClaimComment: false,
      locked: true,
      keywords: [],
    });
    assert.equal(locked.winnabilityScore, 0);

    const duplicate = scoreIssueCandidate({
      title: "RangeError",
      body: "repro",
      labels: ["bug", "duplicate"],
      openLinkedPrs: 0,
      assigneesCount: 0,
      hasClaimComment: false,
      keywords: [],
    });
    assert.equal(duplicate.winnabilityScore, 0);

    const noisyThread = scoreIssueCandidate({
      title: "Bug in parser",
      body: "repro",
      labels: ["bug"],
      openLinkedPrs: 0,
      assigneesCount: 0,
      hasClaimComment: false,
      commentsCount: 12,
      keywords: [],
    });
    assert.equal(noisyThread.winnabilityScore, 60);
  });

  it("counts PRs merged within 14d even if created earlier", () => {
    const now = Date.parse("2026-12-28T00:00:00Z");
    const result = scoreRepoAnalysis({
      repo: "example/active",
      stars: 5000,
      archived: false,
      contributingText: null,
      nowMs: now,
      recentPrs: [
        {
          number: 1,
          merged: true,
          createdAt: "2026-12-01T00:00:00Z",
          mergedAt: "2026-12-26T00:00:00Z",
          authorAssociation: "CONTRIBUTOR",
          isBot: false,
        },
      ],
    });
    assert.equal(result.externalMerged14d, 1);
  });
});

describe("automation helpers", () => {
  it("chunks arrays and checks 24h recency", () => {
    assert.deepEqual(chunkArray([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    const now = Date.parse("2026-12-28T12:00:00Z");
    assert.equal(isCreatedWithinHours("2026-12-28T01:00:00Z", 24, now), true);
    assert.equal(isCreatedWithinHours("2026-12-26T01:00:00Z", 24, now), false);
  });

  it("formats grouped digest and DASHBOARD.md", () => {
    const msg = formatDigestMessage({
      issues: [
        {
          repo: "TanStack/table",
          number: 6742,
          title: "getPageOptions RangeError",
          url: "https://github.com/TanStack/table/issues/6742",
          createdAt: "2026-12-25T00:00:00Z",
          labels: ["bug"],
          commentsCount: 1,
          openLinkedPrs: 0,
          assigneesCount: 0,
          hasClaimComment: false,
          maintainerConfirmed: true,
          hasReproHints: true,
          keywordMatches: ["typescript"],
          winnabilityScore: 80,
        },
      ],
      prUpdates: [
        {
          repo: "TanStack/table",
          number: 6752,
          title: "fix(table-core): return empty array",
          url: "https://github.com/TanStack/table/pull/6752",
          state: "MERGED",
          reviewDecision: "APPROVED",
          commentsCount: 1,
          updatedAt: "2026-12-28T00:00:00Z",
        },
      ],
      analyses: {},
    });
    assert.match(msg, /YOUR PR UPDATES/);
    assert.match(msg, /NEW UNCLAIMED ISSUES \(1\)/);
    assert.match(msg, /Confirmed/);

    assert.deepEqual(parseIssueRef("TanStack/table#6742"), {
      owner: "TanStack",
      name: "table",
      number: 6742,
    });

    const md = buildDashboardMarkdown({
      updatedAt: "2026-12-28T00:00:00Z",
      analyses: [],
      issues: [],
      trackedPrs: [],
    });
    assert.match(md, /# OpenPR Radar Dashboard/);

    const contribMd = buildContributionsMarkdown([
      {
        repo: "TanStack/table",
        number: 6752,
        title: "fix(table-core): return empty array",
        url: "https://github.com/TanStack/table/pull/6752",
        state: "OPEN",
        reviewDecision: null,
        commentsCount: 0,
        updatedAt: "2026-12-28T00:00:00Z",
      },
    ]);
    assert.match(contribMd, /TanStack\/table/);
  });

  it("extracts referenced issue numbers from PR titles/branches/bodies and detects test commands", () => {
    assert.deepEqual(
      extractReferencedIssueNumbers(
        "fix(table): handle #6742, fix/9912, and Closes https://github.com/a/b/issues/1234",
      ),
      [6742, 9912, 1234],
    );
    const detected = detectTestCommands(process.cwd());
    assert.equal(detected.packageManager, "npm");
    assert.ok(detected.commands.includes("npm test"));
  });

  it("truncates digest messages at line boundaries", () => {
    const text = "line1\nhttps://example.com/very-long-url\nline3";
    const truncated = truncateAtLineBoundary(text, 30);
    assert.equal(truncated, "line1\n...(truncated)");
  });

  it("retries transient GraphQL 503 responses and succeeds", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("Service Unavailable", { status: 503 });
      }
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const data = await githubGraphQL<{ ok: boolean }>(
      "query { ok }",
      {},
      "test-token",
      { fetchImpl: mockFetch, maxRetries: 2, retryDelayMs: 1 },
    );
    assert.equal(calls, 2);
    assert.equal(data.ok, true);
  });
});

describe("self-learning & auto-pruning", () => {
  it("learns bounded weights from attributed PR outcomes after min sample", () => {
    const learner = createInitialLearnerState();
    const snapshots = {
      "TanStack/table#1": {
        repo: "TanStack/table",
        number: 1,
        labels: ["bug"],
        maintainerConfirmed: true,
        hasReproHints: true,
        keywordMatches: ["typescript"],
        commentsCount: 1,
        hasClaimComment: false,
        alertedAt: "2026-12-20T00:00:00Z",
      },
      "TanStack/table#2": {
        repo: "TanStack/table",
        number: 2,
        labels: ["bug"],
        maintainerConfirmed: true,
        hasReproHints: true,
        keywordMatches: ["typescript"],
        commentsCount: 0,
        hasClaimComment: false,
        alertedAt: "2026-12-21T00:00:00Z",
      },
      "TanStack/table#3": {
        repo: "TanStack/table",
        number: 3,
        labels: ["bug"],
        maintainerConfirmed: true,
        hasReproHints: true,
        keywordMatches: ["typescript"],
        commentsCount: 2,
        hasClaimComment: false,
        alertedAt: "2026-12-22T00:00:00Z",
      },
    };

    const prs = [1, 2, 3].map((n) => ({
      repo: "TanStack/table",
      number: 100 + n,
      title: `fix #${n}`,
      url: `https://github.com/TanStack/table/pull/${100 + n}`,
      state: "MERGED" as const,
      reviewDecision: "APPROVED",
      commentsCount: 1,
      updatedAt: "2026-12-28T00:00:00Z",
      closingIssueNumbers: [n],
    }));

    const res = updateLearnerFromPrs(learner, prs, snapshots);
    assert.equal(res.updatedCount, 3);
    assert.equal(res.attributedCount, 3);
    assert.equal(learner.health.totalMergedPrs, 3);
    assert.equal(learner.weights.bugLabel, 22);
    assert.equal(getRepoPersonalAdjustment(learner, "TanStack/table"), 15);
  });

  it("auto-prunes consecutive BLOCKED repos while protecting pinnedRepos", () => {
    const pruning = evaluateWatchlistPruning({
      watchlist: {
        keywords: ["typescript"],
        minRepoScore: 40,
        pinnedRepos: ["pinned/blocked"],
        repos: ["pinned/blocked", "unpinned/blocked", "healthy/repo"],
      },
      analyses: {
        "pinned/blocked": {
          repo: "pinned/blocked",
          stars: 1000,
          archived: true,
          externalPrsAllowed: false,
          blockReason: "Archived",
          externalMerged14d: 0,
          externalClosed14d: 0,
          externalMergeRate: 0,
          medianMergeHours: null,
          score: 0,
          verdict: "BLOCKED",
        },
        "unpinned/blocked": {
          repo: "unpinned/blocked",
          stars: 1000,
          archived: true,
          externalPrsAllowed: false,
          blockReason: "Archived",
          externalMerged14d: 0,
          externalClosed14d: 0,
          externalMergeRate: 0,
          medianMergeHours: null,
          score: 0,
          verdict: "BLOCKED",
        },
        "healthy/repo": {
          repo: "healthy/repo",
          stars: 5000,
          archived: false,
          externalPrsAllowed: true,
          blockReason: null,
          externalMerged14d: 5,
          externalClosed14d: 5,
          externalMergeRate: 1,
          medianMergeHours: 12,
          score: 90,
          verdict: "HIGH",
        },
      },
      consecutiveLowRuns: { "unpinned/blocked": 1 },
    });

    assert.deepEqual(pruning.keptRepos, ["pinned/blocked", "healthy/repo"]);
    assert.equal(pruning.prunedRepos.length, 1);
    assert.equal(pruning.prunedRepos[0].repo, "unpinned/blocked");
  });

  it("rotates discovery queries and detects actionable PRs", () => {
    const q0 = buildDiscoveryQueries("language:TypeScript stars:>2500", [
      "react",
      "vitest",
    ], 0);
    const q1 = buildDiscoveryQueries("language:TypeScript stars:>2500", [
      "react",
      "vitest",
    ], 1);
    assert.deepEqual(q0, [
      "language:TypeScript stars:>2500",
      "language:TypeScript stars:>2500 react",
    ]);
    assert.deepEqual(q1, [
      "language:TypeScript stars:>2500",
      "language:TypeScript stars:>2500 vitest",
    ]);

    const now = Date.parse("2026-12-29T00:00:00Z");
    assert.equal(
      getPrActionNeeded(
        {
          repo: "a/b",
          number: 1,
          title: "fix",
          url: "https://github.com/a/b/pull/1",
          state: "OPEN",
          reviewDecision: "CHANGES_REQUESTED",
          commentsCount: 2,
          updatedAt: "2026-12-28T00:00:00Z",
        },
        now,
      ),
      "CHANGES_REQUESTED",
    );
    assert.equal(
      getPrActionNeeded(
        {
          repo: "a/b",
          number: 2,
          title: "fix",
          url: "https://github.com/a/b/pull/2",
          state: "OPEN",
          reviewDecision: null,
          commentsCount: 0,
          updatedAt: "2026-12-20T00:00:00Z",
        },
        now,
      ),
      "STALE_7D",
    );
  });
});
