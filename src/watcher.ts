import { chunkArray, githubGraphQL, splitRepo } from "./github.js";
import type { IssueCandidate, TrackedPrStatus } from "./types.js";

const CLAIM_COMMENT_PATTERN =
  /\b(i(?:'ll| will| would like to|'d like to| am going to)? (?:open|submit|create|take|work on) (?:a )?pr|pr opened|assign (?:this )?to me|taking this)\b/i;

const MAINTAINER_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const REPRO_HINT_PATTERN =
  /(steps to reproduce|repro|stackblitz|codesandbox|rangeerror|typeerror|expected|actual|```)/i;

/**
 * Extract issue numbers referenced in PR titles or branch names (e.g. "#6742", "fix/6742").
 */
export function extractReferencedIssueNumbers(text: string): number[] {
  const nums = new Set<number>();
  for (const match of text.matchAll(/(?:#|issue[-_/]?|fix[-_/])(\d{2,6})\b/gi)) {
    const n = Number(match[1]);
    if (Number.isInteger(n) && n > 0) nums.add(n);
  }
  return Array.from(nums);
}

interface RawRepoIssuesNode {
  pullRequests: {
    nodes: Array<{
      title: string;
      headRefName: string;
    }>;
  };
  issues: {
    nodes: Array<{
      number: number;
      title: string;
      url: string;
      body: string;
      createdAt: string;
      assignees: { totalCount: number };
      labels: { nodes: Array<{ name: string }> };
      comments: {
        totalCount: number;
        nodes: Array<{ body: string; authorAssociation: string }>;
      };
      timelineItems: {
        nodes: Array<{
          __typename: string;
          source?: { __typename: string; state?: string };
        }>;
      };
    }>;
  };
}

/**
 * Compute deterministic winnability score (0-100) for an issue candidate.
 */
export function scoreIssueCandidate(input: {
  title: string;
  body: string;
  labels: string[];
  openLinkedPrs: number;
  assigneesCount: number;
  hasClaimComment: boolean;
  maintainerConfirmed?: boolean;
  keywords: string[];
}): {
  hasReproHints: boolean;
  keywordMatches: string[];
  winnabilityScore: number;
} {
  const combined =
    `${input.title}\n${input.body}\n${input.labels.join(" ")}`.toLowerCase();
  const hasReproHints = REPRO_HINT_PATTERN.test(input.body);
  const keywordMatches = input.keywords.filter((kw) =>
    combined.includes(kw.toLowerCase()),
  );

  if (input.openLinkedPrs > 0 || input.assigneesCount > 0) {
    return { hasReproHints, keywordMatches, winnabilityScore: 0 };
  }

  let score = 40;
  if (input.labels.some((l) => /bug/i.test(l))) score += 20;
  if (input.labels.some((l) => /good first issue|help wanted/i.test(l))) {
    score += 15;
  }
  if (input.maintainerConfirmed) score += 15;
  if (hasReproHints) score += 15;
  score += Math.min(10, keywordMatches.length * 5);
  if (input.hasClaimComment) score -= 25;

  return {
    hasReproHints,
    keywordMatches,
    winnabilityScore: Math.max(0, Math.min(100, score)),
  };
}

/**
 * Batch-fetch unclaimed issues across repositories (8 repos per GraphQL call).
 */
export async function fetchUnclaimedIssuesBatched(
  repos: string[],
  keywords: string[],
  token: string,
): Promise<IssueCandidate[]> {
  const candidates: IssueCandidate[] = [];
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
          pullRequests(states: OPEN, first: 30, orderBy: { field: UPDATED_AT, direction: DESC }) {
            nodes {
              title
              headRefName
            }
          }
          issues(states: OPEN, first: 20, orderBy: { field: CREATED_AT, direction: DESC }) {
            nodes {
              number
              title
              url
              body
              createdAt
              assignees(first: 1) { totalCount }
              labels(first: 8) { nodes { name } }
              comments(last: 5) {
                totalCount
                nodes { body authorAssociation }
              }
              timelineItems(first: 15, itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT]) {
                nodes {
                  __typename
                  ... on CrossReferencedEvent {
                    source {
                      __typename
                      ... on PullRequest { state }
                    }
                  }
                }
              }
            }
          }
        }
      `);
    });

    const query = `query WatchBatch(${varDefs.join(", ")}) { ${fields.join("\n")} }`;
    const data = await githubGraphQL<Record<string, RawRepoIssuesNode | null>>(
      query,
      variables,
      token,
    );

    chunk.forEach((fullName, idx) => {
      const node = data[`r${idx}`];
      if (!node) return;

      const openPrIssueRefs = new Set<number>();
      for (const pr of node.pullRequests?.nodes ?? []) {
        if (!pr) continue;
        for (const num of extractReferencedIssueNumbers(
          `${pr.title} ${pr.headRefName}`,
        )) {
          openPrIssueRefs.add(num);
        }
      }

      for (const issue of node.issues?.nodes ?? []) {
        if (!issue) continue;
        const openLinkedPrs = (issue.timelineItems?.nodes ?? []).filter(
          (item) =>
            item?.source?.__typename === "PullRequest" &&
            item.source.state === "OPEN",
        ).length;

        const assigneesCount = issue.assignees?.totalCount ?? 0;
        if (
          openLinkedPrs > 0 ||
          assigneesCount > 0 ||
          openPrIssueRefs.has(issue.number)
        ) {
          continue;
        }

        const labels = (issue.labels?.nodes ?? []).filter(Boolean).map((l) => l.name);
        const commentNodes = (issue.comments?.nodes ?? []).filter(Boolean);
        const hasClaimComment = commentNodes.some((c) =>
          CLAIM_COMMENT_PATTERN.test(c.body),
        );
        const maintainerConfirmed = commentNodes.some((c) =>
          MAINTAINER_ASSOCIATIONS.has(c.authorAssociation),
        );

        const scored = scoreIssueCandidate({
          title: issue.title,
          body: issue.body,
          labels,
          openLinkedPrs,
          assigneesCount,
          hasClaimComment,
          maintainerConfirmed,
          keywords,
        });

        if (scored.winnabilityScore >= 40) {
          candidates.push({
            repo: fullName,
            number: issue.number,
            title: issue.title,
            url: issue.url,
            createdAt: issue.createdAt,
            labels,
            commentsCount: issue.comments.totalCount,
            openLinkedPrs,
            assigneesCount,
            hasClaimComment,
            maintainerConfirmed,
            hasReproHints: scored.hasReproHints,
            keywordMatches: scored.keywordMatches,
            winnabilityScore: scored.winnabilityScore,
          });
        }
      }
    });
  }

  return candidates.sort((a, b) => b.winnabilityScore - a.winnabilityScore);
}

interface RawTrackedPrSearch {
  search: {
    nodes: Array<{
      number?: number;
      title?: string;
      url?: string;
      state?: "OPEN" | "MERGED" | "CLOSED";
      reviewDecision?: string | null;
      updatedAt?: string;
      comments?: { totalCount: number };
      repository?: { nameWithOwner: string };
    }>;
  };
}

/**
 * Fetch the user's recent PRs across GitHub to track reviews, merges, and comments.
 */
export async function fetchUserTrackedPrs(
  username: string,
  token: string,
): Promise<TrackedPrStatus[]> {
  const cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const q = `is:pr author:${username} updated:>=${cutoff} sort:updated-desc`;

  const gql = `
    query TrackMyPrs($q: String!) {
      search(query: $q, type: ISSUE, first: 20) {
        nodes {
          ... on PullRequest {
            number
            title
            url
            state
            reviewDecision
            updatedAt
            comments { totalCount }
            repository { nameWithOwner }
          }
        }
      }
    }
  `;

  const data = await githubGraphQL<RawTrackedPrSearch>(gql, { q }, token);

  return data.search.nodes
    .filter((n) => n.number && n.repository?.nameWithOwner && n.url && n.state)
    .map((n) => ({
      repo: n.repository!.nameWithOwner,
      number: n.number!,
      title: n.title ?? "",
      url: n.url!,
      state: n.state!,
      reviewDecision: n.reviewDecision ?? null,
      commentsCount: n.comments?.totalCount ?? 0,
      updatedAt: n.updatedAt ?? "",
    }));
}
