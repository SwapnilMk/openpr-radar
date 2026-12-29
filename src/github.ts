const GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_RETRIES = 3;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string; path?: Array<string | number> }>;
}

export interface GraphQLOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitMessage(text: string): boolean {
  return /rate limit|secondary rate limit|abuse detection/i.test(text);
}

/**
 * Execute a GitHub GraphQL query using GITHUB_TOKEN with timeout and retry/backoff.
 */
export async function githubGraphQL<T>(
  query: string,
  variables: Record<string, unknown>,
  token: string,
  options: GraphQLOptions = {},
): Promise<T> {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  const baseDelayMs = options.retryDelayMs ?? 1_000;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchFn(GITHUB_GRAPHQL_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": "openpr-radar/1.0",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const text = await res.text();
        const isRetryable =
          RETRYABLE_STATUSES.has(res.status) ||
          (res.status === 403 && isRateLimitMessage(text));

        if (isRetryable && attempt < maxRetries) {
          const retryAfterSec = Number(res.headers.get("retry-after"));
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? retryAfterSec * 1_000
              : baseDelayMs * 2 ** attempt;
          await sleep(waitMs);
          continue;
        }
        throw new Error(
          `GitHub GraphQL HTTP ${res.status}: ${text.slice(0, 300)}`,
        );
      }

      const json = (await res.json()) as GraphQLResponse<T>;
      if (json.errors && json.errors.length > 0) {
        const unique = Array.from(new Set(json.errors.map((e) => e.message)));
        const msg = unique.join("; ");
        if (!json.data) {
          throw new Error(`GitHub GraphQL error: ${msg}`);
        }
        console.warn(`GitHub GraphQL partial error: ${msg}`);
      }
      if (!json.data) {
        throw new Error("GitHub GraphQL returned empty data");
      }
      return json.data;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const isNetworkOrTimeout =
        lastError.name === "TimeoutError" ||
        lastError.name === "AbortError" ||
        lastError instanceof TypeError;

      if (isNetworkOrTimeout && attempt < maxRetries) {
        await sleep(baseDelayMs * 2 ** attempt);
        continue;
      }
      throw lastError;
    }
  }

  throw lastError ?? new Error("GitHub GraphQL failed after retries");
}

export function splitRepo(fullName: string): { owner: string; name: string } {
  const [owner, name] = fullName.split("/");
  if (!owner || !name) {
    throw new Error(`Invalid repo format "${fullName}", expected owner/name`);
  }
  return { owner, name };
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  if (size <= 0) throw new Error("Chunk size must be positive");
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
