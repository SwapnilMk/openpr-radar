import { chunkArray, githubGraphQL, splitRepo } from "./github.js";
import type { PullRequestSummary, RepoAnalysis } from "./types.js";

const BLOCKED_CONTRIBUTING_PATTERNS: Array<{ pattern: RegExp; reason: string }> =
  [
    {
      pattern: /no longer accepting external pull requests/i,
      reason: "CONTRIBUTING.md: no longer accepting external PRs",
    },
    {
      pattern: /not accepting (?:external|community) (?:pull requests|prs)/i,
      reason: "CONTRIBUTING.md: external PRs paused",
    },
    {
      pattern: /don'?t have the capacity to (?:properly )?facilitate community/i,
      reason: "CONTRIBUTING.md: community PRs paused",
    },
    {
      pattern: /pull requests are limited to collaborators/i,
      reason: "Collaborators-only PR policy",
    },
  ];

const EXTERNAL_ASSOCIATIONS = new Set([
  "NONE",
  "FIRST_TIME_CONTRIBUTOR",
  "FIRST_TIMER",
  "CONTRIBUTOR",
]);

/**
 * Inspect CONTRIBUTING.md text for explicit external-PR bans.
 */
export function detectContributingBlock(
  contributingText: string | null,
): string | null {
  if (!contributingText) return null;
  for (const { pattern, reason } of BLOCKED_CONTRIBUTING_PATTERNS) {
    if (pattern.test(contributingText)) {
      return reason;
    }
  }
  return null;
}

/**
 * Score a repository's mergeability (0-100) using deterministic rules.
 */
export function scoreRepoAnalysis(input: {
  repo: string;
  stars: number;
  archived: boolean;
  contributingText: string | null;
  recentPrs: PullRequestSummary[];
  nowMs?: number;
}): RepoAnalysis {
  const nowMs = input.nowMs ?? Date.now();
  const cutoff14d = nowMs - 14 * 24 * 60 * 60 * 1000;

  if (input.archived) {
    return {
      repo: input.repo,
      stars: input.stars,
      archived: true,
      externalPrsAllowed: false,
      blockReason: "Repository is archived",
      externalMerged14d: 0,
      externalClosed14d: 0,
      externalMergeRate: 0,
      medianMergeHours: null,
      score: 0,
      verdict: "BLOCKED",
    };
  }

  const blockReason = detectContributingBlock(input.contributingText);
  if (blockReason) {
    return {
      repo: input.repo,
      stars: input.stars,
      archived: false,
      externalPrsAllowed: false,
      blockReason,
      externalMerged14d: 0,
      externalClosed14d: 0,
      externalMergeRate: 0,
      medianMergeHours: null,
      score: 0,
      verdict: "BLOCKED",
    };
  }

  const recentExternal = input.recentPrs.filter((pr) => {
    if (pr.isBot || !EXTERNAL_ASSOCIATIONS.has(pr.authorAssociation)) {
      return false;
    }
    const activityIso = pr.mergedAt ?? pr.closedAt ?? pr.createdAt;
    return Date.parse(activityIso) >= cutoff14d;
  });

  const mergedExternal = recentExternal.filter((pr) => pr.merged && pr.mergedAt);
  const externalMerged14d = mergedExternal.length;
  const externalClosed14d = recentExternal.length;
  const externalMergeRate =
    externalClosed14d > 0 ? externalMerged14d / externalClosed14d : 0;

  const mergeHours = mergedExternal
    .map((pr) => (Date.parse(pr.mergedAt!) - Date.parse(pr.createdAt)) / 3_600_000)
    .filter((h) => Number.isFinite(h) && h >= 0)
    .sort((a, b) => a - b);

  const medianMergeHours =
    mergeHours.length > 0
      ? Math.round(mergeHours[Math.floor(mergeHours.length / 2)] * 10) / 10
      : null;

  let score = 20;
  score += Math.min(35, externalMerged14d * 7);
  score += Math.round(externalMergeRate * 30);
  if (medianMergeHours !== null) {
    if (medianMergeHours <= 48) score += 15;
    else if (medianMergeHours <= 168) score += 8;
  }
  score = Math.max(0, Math.min(100, score));

  const verdict: RepoAnalysis["verdict"] =
    score >= 70 ? "HIGH" : score >= 40 ? "MEDIUM" : "LOW";

  return {
    repo: input.repo,
    stars: input.stars,
    archived: false,
    externalPrsAllowed: true,
    blockReason: null,
    externalMerged14d,
    externalClosed14d,
    externalMergeRate: Math.round(externalMergeRate * 100) / 100,
    medianMergeHours,
    score,
    verdict,
  };
}

interface RawRepoNode {
  stargazerCount: number;
  isArchived: boolean;
  contributingUpper: { text?: string } | null;
  contributingLower: { text?: string } | null;
  pullRequests: {
    nodes: Array<{
      number: number;
      merged: boolean;
      createdAt: string;
      mergedAt: string | null;
      closedAt: string | null;
      authorAssociation: string;
      author: { __typename: string; login: string } | null;
    }>;
  };
}

/**
 * Batch-analyze repositories via aliased GraphQL queries (8 repos per request).
 */
export async function analyzeReposBatched(
  repos: string[],
  token: string,
): Promise<RepoAnalysis[]> {
  const results: RepoAnalysis[] = [];
  const chunks = chunkArray(repos, 8);

  for (const chunk of chunks) {
    const varDefs: string[] = [];
    const fields: string[] = [];
    const variables: Record<string, string> = {};

    chunk.forEach((fullName, idx) => {
      const { owner, name } = splitRepo(fullName);
      varDefs.push(`$o${idx}: String!`, `$n${idx}: String!`);
      variables[`o${idx}`] = owner;
      variables[`n${idx}`] = name;
      fields.push(`
        r${idx}: repository(owner: $o${idx}, name: $n${idx}) {
          stargazerCount
          isArchived
          contributingUpper: object(expression: "HEAD:CONTRIBUTING.md") {
            ... on Blob { text }
          }
          contributingLower: object(expression: "HEAD:contributing.md") {
            ... on Blob { text }
          }
          pullRequests(states: [MERGED, CLOSED], first: 25, orderBy: { field: UPDATED_AT, direction: DESC }) {
            nodes {
              number
              merged
              createdAt
              mergedAt
              closedAt
              authorAssociation
              author {
                __typename
                login
              }
            }
          }
        }
      `);
    });

    const query = `query AnalyzeBatch(${varDefs.join(", ")}) { ${fields.join("\n")} }`;
    const data = await githubGraphQL<Record<string, RawRepoNode | null>>(
      query,
      variables,
      token,
    );

    chunk.forEach((fullName, idx) => {
      const node = data[`r${idx}`];
      if (!node) return;
      const contributingText =
        node.contributingUpper?.text ?? node.contributingLower?.text ?? null;
      const recentPrs: PullRequestSummary[] = node.pullRequests.nodes.map(
        (pr) => ({
          number: pr.number,
          merged: pr.merged,
          createdAt: pr.createdAt,
          mergedAt: pr.mergedAt,
          closedAt: pr.closedAt,
          authorAssociation: pr.authorAssociation,
          isBot:
            pr.author?.__typename === "Bot" ||
            (pr.author?.login.endsWith("[bot]") ?? false),
        }),
      );

      results.push(
        scoreRepoAnalysis({
          repo: fullName,
          stars: node.stargazerCount,
          archived: node.isArchived,
          contributingText,
          recentPrs,
        }),
      );
    });
  }

  return results;
}

interface RawSearchRepos {
  search: {
    nodes: Array<{ nameWithOwner?: string }>;
  };
}

/**
 * Build rotated discovery queries so repeated runs explore beyond the top 25 results.
 */
export function buildDiscoveryQueries(
  baseQuery: string,
  keywords: string[],
  dayIndex = Math.floor(Date.now() / 86_400_000),
): string[] {
  const queries = [baseQuery];
  if (keywords.length > 0) {
    const kw = keywords[Math.abs(dayIndex) % keywords.length];
    if (kw && !baseQuery.toLowerCase().includes(kw.toLowerCase())) {
      queries.push(`${baseQuery} ${kw}`);
    }
  }
  return queries;
}

/**
 * Discover active repositories matching a GitHub search query (with keyword rotation).
 */
export async function discoverRepos(
  baseQuery: string,
  maxRepos: number,
  token: string,
  keywords: string[] = [],
  dayIndex?: number,
): Promise<string[]> {
  const cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const gql = `
    query DiscoverRepos($q: String!, $first: Int!) {
      search(query: $q, type: REPOSITORY, first: $first) {
        nodes {
          ... on Repository {
            nameWithOwner
          }
        }
      }
    }
  `;

  const seen = new Set<string>();
  const queries = buildDiscoveryQueries(baseQuery, keywords, dayIndex);

  for (const qBase of queries) {
    if (seen.size >= maxRepos) break;
    const fullQuery = `${qBase} pushed:>=${cutoff} sort:updated-desc`;
    const remaining = Math.min(25, maxRepos - seen.size);
    const data = await githubGraphQL<RawSearchRepos>(
      gql,
      { q: fullQuery, first: remaining },
      token,
    );

    for (const node of data.search.nodes) {
      if (node.nameWithOwner) {
        seen.add(node.nameWithOwner);
      }
    }
  }

  return Array.from(seen).slice(0, maxRepos);
}
