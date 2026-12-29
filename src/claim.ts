import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { githubGraphQL, splitRepo } from "./github.js";

/**
 * Parse an issue reference like "TanStack/table#6742" into owner, repo, and number.
 */
export function parseIssueRef(ref: string): {
  owner: string;
  name: string;
  number: number;
} {
  const hashIdx = ref.lastIndexOf("#");
  if (hashIdx === -1) {
    throw new Error(`Invalid issue ref "${ref}", expected owner/repo#number`);
  }
  const fullRepo = ref.slice(0, hashIdx);
  const num = Number(ref.slice(hashIdx + 1));
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`Invalid issue number in "${ref}"`);
  }
  const { owner, name } = splitRepo(fullRepo);
  return { owner, name, number: num };
}

/**
 * Detect package manager and test/lint/typecheck commands from a cloned repo.
 */
export function detectTestCommands(repoDir: string): {
  packageManager: string;
  installCommand: string;
  commands: string[];
} {
  let pm = "npm";
  if (existsSync(resolve(repoDir, "pnpm-lock.yaml"))) pm = "pnpm";
  else if (existsSync(resolve(repoDir, "yarn.lock"))) pm = "yarn";
  else if (
    existsSync(resolve(repoDir, "bun.lockb")) ||
    existsSync(resolve(repoDir, "bun.lock"))
  ) {
    pm = "bun";
  }

  const installCommand = pm === "npm" ? "npm install" : `${pm} install`;
  const commands: string[] = [];
  const pkgPath = resolve(repoDir, "package.json");

  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};
      const runPrefix = pm === "npm" ? "npm run" : pm;
      for (const key of [
        "test",
        "test:lib",
        "test:unit",
        "typecheck",
        "test:types",
        "lint",
      ]) {
        if (scripts[key]) {
          commands.push(
            key === "test" ? `${pm} test` : `${runPrefix} ${key}`,
          );
        }
      }
    } catch {
      // ignore invalid package.json
    }
  }

  return { packageManager: pm, installCommand, commands };
}

function ensureRemote(repoDir: string, remoteName: string, url: string): void {
  try {
    const existing = execFileSync("git", ["remote", "get-url", remoteName], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (existing !== url) {
      execFileSync("git", ["remote", "set-url", remoteName, url], {
        cwd: repoDir,
        stdio: "inherit",
      });
    }
  } catch {
    execFileSync("git", ["remote", "add", remoteName, url], {
      cwd: repoDir,
      stdio: "inherit",
    });
  }
}

function resolveDefaultBaseRef(repoDir: string, remoteName: string): string {
  try {
    execFileSync("git", ["remote", "set-head", remoteName, "--auto"], {
      cwd: repoDir,
      stdio: "ignore",
    });
  } catch {
    // ignore if remote HEAD cannot be auto-detected
  }

  for (const candidate of [
    `refs/remotes/${remoteName}/HEAD`,
    `refs/remotes/${remoteName}/main`,
    `refs/remotes/${remoteName}/master`,
  ]) {
    try {
      execFileSync("git", ["rev-parse", "--verify", candidate], {
        cwd: repoDir,
        stdio: "ignore",
      });
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return "HEAD";
}

export interface IssueBrief {
  title: string;
  url: string;
  labels: string[];
  body: string;
}

/**
 * Fetch a concise issue brief from GitHub GraphQL (optional, requires token).
 */
export async function fetchIssueBrief(
  owner: string,
  name: string,
  number: number,
  token: string,
): Promise<IssueBrief | null> {
  const gql = `
    query IssueBrief($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        issue(number: $number) {
          title
          url
          body
          labels(first: 8) { nodes { name } }
        }
      }
    }
  `;
  const data = await githubGraphQL<{
    repository: {
      issue: {
        title: string;
        url: string;
        body: string;
        labels: { nodes: Array<{ name: string }> };
      } | null;
    } | null;
  }>(gql, { owner, name, number }, token);

  const issue = data.repository?.issue;
  if (!issue) return null;
  return {
    title: issue.title,
    url: issue.url,
    labels: (issue.labels?.nodes ?? []).map((l) => l.name),
    body: issue.body,
  };
}

/**
 * Refuse to overwrite/switch branches if an existing clone has uncommitted changes.
 */
export function ensureCleanWorkingTree(repoDir: string): void {
  const status = execFileSync("git", ["status", "--porcelain"], {
    cwd: repoDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (status.length > 0) {
    throw new Error(
      `Refusing to switch branch in ${repoDir}: working tree has uncommitted changes.\n${status}`,
    );
  }
}

/**
 * Prepare a local git branch for working on an issue under parentDir/<repo>.
 */
export function prepareIssueBranch(
  ref: string,
  parentDir: string,
  forkOwner?: string,
): {
  repoDir: string;
  branch: string;
  installCommand: string;
  testCommands: string[];
} {
  const { owner, name, number } = parseIssueRef(ref);
  const cloneOwner = forkOwner || owner;
  const repoDir = resolve(parentDir, name);
  const branch = `fix/${name.toLowerCase()}-${number}`;
  const upstreamUrl = `https://github.com/${owner}/${name}.git`;

  mkdirSync(parentDir, { recursive: true });
  if (!existsSync(repoDir)) {
    execFileSync(
      "git",
      ["clone", `https://github.com/${cloneOwner}/${name}.git`, repoDir],
      { stdio: "inherit" },
    );
  } else {
    ensureCleanWorkingTree(repoDir);
  }

  const syncRemote = forkOwner && forkOwner !== owner ? "upstream" : "origin";
  if (syncRemote === "upstream") {
    ensureRemote(repoDir, "upstream", upstreamUrl);
  }
  execFileSync("git", ["fetch", syncRemote, "--prune"], {
    cwd: repoDir,
    stdio: "inherit",
  });
  const baseRef = resolveDefaultBaseRef(repoDir, syncRemote);

  execFileSync("git", ["checkout", "-B", branch, baseRef], {
    cwd: repoDir,
    stdio: "inherit",
  });

  const detected = detectTestCommands(repoDir);
  return {
    repoDir,
    branch,
    installCommand: detected.installCommand,
    testCommands: detected.commands,
  };
}
