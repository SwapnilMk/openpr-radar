import type {
  IssueCandidate,
  RepoAnalysis,
  TrackedPrStatus,
} from "./types.js";

/**
 * Format a single grouped digest message for new issues and PR updates.
 */
export function formatDigestMessage(input: {
  issues: IssueCandidate[];
  prUpdates: TrackedPrStatus[];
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

async function postChecked(
  name: string,
  url: string,
  init: RequestInit,
): Promise<void> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${name} failed (${res.status}): ${body.slice(0, 200)}`);
  }
}

export async function sendDigestNotification(input: {
  issues: IssueCandidate[];
  prUpdates: TrackedPrStatus[];
  analyses: Record<string, RepoAnalysis>;
}): Promise<void> {
  if (input.issues.length === 0 && input.prUpdates.length === 0) return;

  const message = formatDigestMessage(input);

  const discordWebhook = process.env.DISCORD_WEBHOOK_URL?.trim();
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChatId = process.env.TELEGRAM_CHAT_ID?.trim();

  if (discordWebhook) {
    await postChecked("Discord", discordWebhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: message.slice(0, 1950) }),
    });
  }

  if (tgToken && tgChatId) {
    await postChecked(
      "Telegram",
      `https://api.telegram.org/bot${tgToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: tgChatId,
          text: message.slice(0, 4000),
          disable_web_page_preview: true,
        }),
      },
    );
  }
}
