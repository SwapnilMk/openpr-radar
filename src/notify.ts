import type {
  IssueCandidate,
  RepoAnalysis,
  TrackedPrStatus,
} from "./types.js";
import { getPrActionNeeded } from "./watcher.js";

/**
 * Format a single grouped digest message for new issues and PR updates.
 */
export function formatDigestMessage(input: {
  issues: IssueCandidate[];
  prUpdates: TrackedPrStatus[];
  actionablePrs?: TrackedPrStatus[];
  analyses: Record<string, RepoAnalysis>;
}): string {
  const parts: string[] = [];

  if (input.prUpdates.length > 0) {
    parts.push("YOUR PR UPDATES:");
    for (const pr of input.prUpdates.slice(0, 5)) {
      const review = pr.reviewDecision ? ` (${pr.reviewDecision})` : "";
      parts.push(
        `• [${pr.state}${review}] ${pr.repo}#${pr.number}: ${pr.title}\n  ${pr.url}`,
      );
    }
  }

  if (input.actionablePrs && input.actionablePrs.length > 0) {
    parts.push("ACTIONABLE PRs (NEEDS ATTENTION):");
    for (const pr of input.actionablePrs.slice(0, 5)) {
      const action = getPrActionNeeded(pr) ?? "OPEN";
      parts.push(
        `• [${action}] ${pr.repo}#${pr.number}: ${pr.title}\n  ${pr.url}`,
      );
    }
  }

  if (input.issues.length > 0) {
    parts.push(`NEW UNCLAIMED ISSUES (${input.issues.length}):`);
    for (const issue of input.issues.slice(0, 8)) {
      const a = input.analyses[issue.repo];
      const repoTag = a ? `Repo ${a.score}/100` : "Repo N/A";
      const confirmed = issue.maintainerConfirmed ? " | Confirmed" : "";
      const claim = issue.hasClaimComment ? " [claim comment]" : "";
      parts.push(
        `• [${issue.winnabilityScore}/100 | ${repoTag}${confirmed}${claim}] ${issue.repo}#${issue.number}: ${issue.title}\n  ${issue.url}`,
      );
    }
    if (input.issues.length > 8) {
      parts.push(`...and ${input.issues.length - 8} more (see DASHBOARD.md).`);
    }
  }

  return parts.join("\n\n");
}

/**
 * Truncate text at a line boundary so URLs and bullets are never cut mid-line.
 */
export function truncateAtLineBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const suffix = "\n...(truncated)";
  const budget = Math.max(0, maxLen - suffix.length);
  const slice = text.slice(0, budget);
  const lastNewline = slice.lastIndexOf("\n");
  const head = lastNewline > 0 ? slice.slice(0, lastNewline) : slice;
  return `${head}${suffix}`;
}

async function postChecked(
  name: string,
  url: string,
  init: RequestInit,
): Promise<void> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${name} failed (${res.status}): ${body.slice(0, 200)}`);
  }
}

export async function sendDigestNotification(input: {
  issues: IssueCandidate[];
  prUpdates: TrackedPrStatus[];
  actionablePrs?: TrackedPrStatus[];
  analyses: Record<string, RepoAnalysis>;
}): Promise<void> {
  if (input.issues.length === 0 && input.prUpdates.length === 0) return;

  const message = formatDigestMessage(input);

  const discordWebhook = process.env.DISCORD_WEBHOOK_URL?.trim();
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChatId = process.env.TELEGRAM_CHAT_ID?.trim();

  const deliveries: Array<Promise<void>> = [];

  if (discordWebhook) {
    deliveries.push(
      postChecked("Discord", discordWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: truncateAtLineBoundary(message, 1950),
        }),
      }),
    );
  }

  if (tgToken && tgChatId) {
    deliveries.push(
      postChecked(
        "Telegram",
        `https://api.telegram.org/bot${tgToken}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: tgChatId,
            text: truncateAtLineBoundary(message, 4000),
            disable_web_page_preview: true,
          }),
        },
      ),
    );
  }

  const results = await Promise.allSettled(deliveries);
  const failures = results
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));

  if (failures.length > 0) {
    throw new Error(`Notification delivery failed: ${failures.join("; ")}`);
  }
}
