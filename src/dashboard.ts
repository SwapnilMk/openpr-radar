import type {
  IssueCandidate,
  RepoAnalysis,
  TrackedPrStatus,
} from "./types.js";

/**
 * Render DASHBOARD.md showing repo merge scores, tracked PRs, and top unclaimed issues.
 */
export function buildDashboardMarkdown(input: {
  updatedAt: string;
  analyses: RepoAnalysis[];
  issues: IssueCandidate[];
  trackedPrs: TrackedPrStatus[];
}): string {
  const lines: string[] = [
    "# OpenPR Radar Dashboard",
    "",
    `_Last updated: ${input.updatedAt}_`,
    "",
    "## Repo Mergeability Scores",
    "",
    "| Repo | Verdict | Score | 14d External Merged | Merge Rate | Median Merge | Notes |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | :--- |",
  ];

  const sortedRepos = [...input.analyses].sort((a, b) => b.score - a.score);
  for (const r of sortedRepos) {
    const merged = `${r.externalMerged14d}/${r.externalClosed14d}`;
    const rate = `${Math.round(r.externalMergeRate * 100)}%`;
    const median =
      r.medianMergeHours !== null ? `${r.medianMergeHours}h` : "n/a";
    const notes = r.blockReason ?? "Open to external PRs";
    lines.push(
      `| [${r.repo}](https://github.com/${r.repo}) | **${r.verdict}** | ${r.score}/100 | ${merged} | ${rate} | ${median} | ${notes} |`,
    );
  }

  if (input.trackedPrs.length > 0) {
    lines.push(
      "",
      "## Your Recent Pull Requests",
      "",
      "| PR | State | Review | Comments |",
      "| :--- | :--- | :--- | ---: |",
    );
    for (const pr of input.trackedPrs) {
      lines.push(
        `| [${pr.repo}#${pr.number}: ${pr.title}](${pr.url}) | ${pr.state} | ${pr.reviewDecision ?? "PENDING"} | ${pr.commentsCount} |`,
      );
    }
  }

  if (input.issues.length > 0) {
    lines.push(
      "",
      "## Latest Unclaimed Issues (0 Open PRs)",
      "",
      "| Score | Issue | Labels | Confirmed | Repro |",
      "| ---: | :--- | :--- | :--- | :--- |",
    );
    for (const issue of input.issues.slice(0, 25)) {
      const labels = issue.labels.join(", ") || "none";
      const confirmed = issue.maintainerConfirmed ? "Yes" : "No";
      const repro = issue.hasReproHints ? "Yes" : "No";
      lines.push(
        `| ${issue.winnabilityScore}/100 | [${issue.repo}#${issue.number}: ${issue.title}](${issue.url}) | ${labels} | ${confirmed} | ${repro} |`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * Render a compact Markdown table of merged/open PRs for your GitHub Profile README.
 */
export function buildContributionsMarkdown(
  trackedPrs: TrackedPrStatus[],
): string {
  const lines: string[] = [
    "### Recent Open Source Contributions",
    "",
    "| Repository | Pull Request | Status |",
    "| :--- | :--- | :--- |",
  ];
  for (const pr of trackedPrs.slice(0, 10)) {
    const badge =
      pr.state === "MERGED"
        ? "Merged"
        : pr.state === "OPEN"
          ? "Open"
          : "Closed";
    lines.push(
      `| [${pr.repo}](https://github.com/${pr.repo}) | [#${pr.number} ${pr.title}](${pr.url}) | ${badge} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
