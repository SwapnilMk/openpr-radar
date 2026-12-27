import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectContributingBlock, scoreRepoAnalysis } from "../src/analyzer.js";
import { detectTestCommands, parseIssueRef } from "../src/claim.js";
import {
  buildContributionsMarkdown,
  buildDashboardMarkdown,
} from "../src/dashboard.js";
import { chunkArray } from "../src/github.js";
import { isCreatedWithinHours } from "../src/index.js";
import { formatDigestMessage } from "../src/notify.js";
import {
  extractReferencedIssueNumbers,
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

  it("extracts referenced issue numbers from PR titles/branches and detects test commands", () => {
    assert.deepEqual(
      extractReferencedIssueNumbers("fix(table): handle #6742 and fix/9912"),
      [6742, 9912],
    );
    const detected = detectTestCommands(process.cwd());
    assert.equal(detected.packageManager, "npm");
    assert.ok(detected.commands.includes("npm test"));
  });
});
