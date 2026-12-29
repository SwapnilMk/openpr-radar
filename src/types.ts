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
  pinnedRepos?: string[];
  repos: string[];
}

export interface PullRequestSummary {
  number: number;
  merged: boolean;
  createdAt: string;
  mergedAt: string | null;
  closedAt?: string | null;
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
  createdAt?: string;
  mergedAt?: string | null;
  closingIssueNumbers?: number[];
}

export interface IssueFeatureSnapshot {
  repo: string;
  number: number;
  labels: string[];
  maintainerConfirmed: boolean;
  hasReproHints: boolean;
  keywordMatches: string[];
  commentsCount: number;
  hasClaimComment: boolean;
  alertedAt: string;
}

export interface LearnedWeights {
  base: number;
  bugLabel: number;
  goodFirstIssue: number;
  maintainerConfirmed: number;
  reproHints: number;
  keywordPerMatch: number;
  freshIssue: number;
  highCommentsPenalty: number;
  claimCommentPenalty: number;
}

export interface RepoOutcomeStats {
  merged: number;
  closed: number;
}

export interface RadarHealthStats {
  totalAlerted: number;
  totalMergedPrs: number;
  totalClosedPrs: number;
  attributedOutcomes: number;
  lastLearnedAt: string;
}

export interface LearnerState {
  version: number;
  weights: LearnedWeights;
  repoOutcomes: Record<string, RepoOutcomeStats>;
  processedPrOutcomes: Record<string, "MERGED" | "CLOSED">;
  health: RadarHealthStats;
}

export interface SeenState {
  seenIssueKeys: string[];
  trackedPrSignatures: Record<string, string>;
  lastRunAt: string;
  repoAnalyses: Record<string, RepoAnalysis>;
  issueSnapshots?: Record<string, IssueFeatureSnapshot>;
  consecutiveLowRepoRuns?: Record<string, number>;
}
