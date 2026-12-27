export interface DiscoverConfig {
  query: string;
  maxRepos: number;
  maxWatchlistSize: number;
}

export interface WatchlistConfig {
  githubUsername?: string;
  keywords: string[];
  minRepoScore: number;
  discover?: DiscoverConfig;
  repos: string[];
}

export interface PullRequestSummary {
  number: number;
  merged: boolean;
  createdAt: string;
  mergedAt: string | null;
  authorAssociation: string;
  isBot: boolean;
}

export interface RepoAnalysis {
  repo: string;
  stars: number;
  archived: boolean;
  externalPrsAllowed: boolean;
  blockReason: string | null;
  externalMerged14d: number;
  externalClosed14d: number;
  externalMergeRate: number;
  medianMergeHours: number | null;
  score: number;
  verdict: "HIGH" | "MEDIUM" | "LOW" | "BLOCKED";
}

export interface IssueCandidate {
  repo: string;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  labels: string[];
  commentsCount: number;
  openLinkedPrs: number;
  assigneesCount: number;
  hasClaimComment: boolean;
  maintainerConfirmed: boolean;
  hasReproHints: boolean;
  keywordMatches: string[];
  winnabilityScore: number;
}

export interface TrackedPrStatus {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  reviewDecision: string | null;
  commentsCount: number;
  updatedAt: string;
}

export interface SeenState {
  seenIssueKeys: string[];
  trackedPrSignatures: Record<string, string>;
  lastRunAt: string;
  repoAnalyses: Record<string, RepoAnalysis>;
}
