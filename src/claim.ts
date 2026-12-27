import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { splitRepo } from "./github.js";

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

  mkdirSync(parentDir, { recursive: true });
  if (!existsSync(repoDir)) {
    execFileSync(
      "git",
      ["clone", `https://github.com/${cloneOwner}/${name}.git`, repoDir],
      { stdio: "inherit" },
    );
  }
  execFileSync("git", ["checkout", "-B", branch], {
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
