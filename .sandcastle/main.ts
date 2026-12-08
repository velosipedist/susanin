// Sequential Reviewer — implement-then-review loop
//
// Each iteration gets its own explicitly named branch. The first is cut from
// the base branch passed via --branch; every later one is cut from the
// previous iteration's finished branch:
//
//   1. Implement: an agent picks an issue, implements it, and commits.
//   2. Review:    a second agent reviews only this round's diff and may commit.
//   3. Chain:     the finished branch becomes the base for the next round.
//
// After the loop, the last finished branch (which contains every completed
// round) is merged into --branch with a single --no-ff merge commit.
//
// Usage:
//   pnpm sandcastle --branch=<base-branch>
// Or directly:
//   npx tsx .sandcastle/main.ts --branch=<base-branch>

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as sandcastle from "@ai-hero/sandcastle";
import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    branch: { type: "string" },
  },
  allowPositionals: true,
});

// The final merge lands on this branch, so it must be known up front. Fail
// before creating any sandbox or worktree.
if (values.branch === undefined || values.branch === "") {
  console.error("Missing required --branch=<base-branch> argument.");
  console.error("Usage: pnpm sandcastle --branch=<base-branch>");
  process.exit(1);
}

const baseBranch = values.branch;

// ---------------------------------------------------------------------------
// Git helpers
// ---------------------------------------------------------------------------

/** Run git on the host and return trimmed stdout; surface git's stderr on failure. */
function git(args: string[], cwd = process.cwd()): string {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  } catch (error) {
    const stderr =
      error instanceof Error && "stderr" in error
        ? String(error.stderr).trim()
        : "";
    throw new Error(
      `git ${args.join(" ")} failed${stderr === "" ? "" : `:\n${stderr}`}`,
    );
  }
}

/** Path of the worktree that has `branch` checked out, if any. */
function findWorktreeForBranch(
  branch: string,
  repoRoot: string,
): string | undefined {
  let path: string | undefined;
  for (const line of git(["worktree", "list", "--porcelain"], repoRoot).split(
    "\n",
  )) {
    if (line.startsWith("worktree ")) {
      path = line.slice("worktree ".length).trim();
    } else if (line === `branch refs/heads/${branch}`) {
      return path;
    }
  }
  return undefined;
}

/** Abort an in-progress merge, ignoring "no merge to abort" errors. */
function abortMergeIfStarted(worktreePath: string): void {
  try {
    git(["merge", "--abort"], worktreePath);
  } catch {
    // The merge never started (or already finished); nothing to undo.
  }
}

/**
 * Merge the final chained branch into --branch with one --no-ff merge commit.
 *
 * If the base is checked out somewhere, merge in that worktree so its files
 * and index stay in sync. If it is not checked out, use a temporary worktree
 * so the user's current checkout is left alone.
 */
function mergeFinalBranch(lastBranch: string, repoRoot: string): void {
  const message = `Merge ${lastBranch} into ${baseBranch}`;
  const baseWorktree = findWorktreeForBranch(baseBranch, repoRoot);

  if (baseWorktree !== undefined) {
    try {
      git(["merge", "--no-ff", "-m", message, lastBranch], baseWorktree);
    } catch (error) {
      abortMergeIfStarted(baseWorktree);
      throw error;
    }
  } else {
    const worktreesDir = join(repoRoot, ".sandcastle", "worktrees");
    mkdirSync(worktreesDir, { recursive: true });
    const tempWorktree = join(worktreesDir, `_final-merge-${Date.now()}`);

    git(["worktree", "add", tempWorktree, baseBranch], repoRoot);
    try {
      git(["merge", "--no-ff", "-m", message, lastBranch], tempWorktree);
    } catch (error) {
      abortMergeIfStarted(tempWorktree);
      throw error;
    } finally {
      try {
        git(["worktree", "remove", "--force", tempWorktree], repoRoot);
      } catch {
        console.warn(
          `Could not remove temporary merge worktree at ${tempWorktree}.`,
        );
      }
    }
  }

  const sha = git(["rev-parse", "--short", baseBranch], repoRoot);
  console.log(`Merged ${lastBranch} into ${baseBranch} (${sha}) with --no-ff.`);
}

// ---------------------------------------------------------------------------
// Base branch
// ---------------------------------------------------------------------------

const repoRoot = git(["rev-parse", "--show-toplevel"]);

try {
  git(["rev-parse", "--verify", `refs/heads/${baseBranch}`], repoRoot);
} catch {
  // No such branch yet: create the ref from HEAD without moving the user's
  // current checkout. The final merge below will target this ref.
  git(["branch", baseBranch, "HEAD"], repoRoot);
  console.log(`Created base branch '${baseBranch}' from HEAD.`);
}

console.log(
  `Base branch: ${baseBranch} (${git(["rev-parse", "--short", baseBranch], repoRoot)})`,
);

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Maximum number of implement→review cycles to run before stopping.
// Each cycle works on one issue. Raise this to process more issues per run.
const MAX_ITERATIONS = 20;
const MODELS = {
  coding: {
    name: "deepseek/deepseek-flash",
    effort: "max",
  },
  review: {
    name: "deepseek/deepseek-flash",
    effort: "max",
  },
} as const;

// Hooks run inside the sandbox when it starts, before the first agent run.
// pnpm install ensures the sandbox has fresh dependencies.
const hooks = {
  sandbox: { onSandboxReady: [{ command: "pnpm install" }] },
};

// Copy node_modules from the host into the worktree before the sandbox
// starts. Avoids a full npm install from scratch; the hook above handles
// platform-specific binaries and any packages added since the last copy.
const copyToWorktree = ["node_modules"];

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

// The branch this iteration should start from. The first round starts from
// --branch; each completed round moves the chain forward.
let currentBase = baseBranch;
let lastFinishedBranch: string | undefined = undefined;

for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
  console.log(`\n=== Iteration ${iteration}/${MAX_ITERATIONS} ===\n`);

  // Fresh named branch per iteration. Date.now() keeps names unique even if
  // two rounds were to start within the same minute.
  const branch = `RALPH/seq-rev/${Date.now()}`;

  // Cut this round's branch from the previous finished branch so it includes
  // all earlier rounds.
  const sandbox = await sandcastle.createSandbox({
    branch,
    baseBranch: currentBase,
    sandbox: seatbelt(),
    hooks,
    copyToWorktree,
  });

  let closeResult: sandcastle.CloseResult | undefined;
  try {
    // -----------------------------------------------------------------------
    // Phase 1: Implement
    //
    // An agent picks the next open issue, writes the implementation (using
    // RGR: Red → Green → Repeat → Refactor), and commits the result.
    //
    // The agent signals completion via <promise>COMPLETE</promise> when done.
    // -----------------------------------------------------------------------
    // One iteration so each outer pass implements a single issue, then hands
    // it to the reviewer. A higher value lets the agent drain the whole
    // backlog onto this one branch in a single pass, which defeats the
    // per-issue review.
    const implement = await sandbox.run({
      name: "implementer",
      maxIterations: 1,
      // Sandcastle 0.14.0 calls the pre-v2 OpenCode export command; see
      // mattpocock/sandcastle#1509. Re-enable once the upstream fix lands.
      agent: sandcastle.opencode(`${MODELS.coding.name}#${MODELS.coding.effort}`, {
        captureSessions: false,
      }),
      promptFile: "./.sandcastle/implement-prompt.md",
    });

    if (!implement.commits.length) {
      // No commits means the backlog is empty or every remaining issue is
      // blocked — there is nothing left to implement or review, so stop.
      console.log("Implementation agent made no commits. Stopping.");
      break;
    }

    console.log(`\nImplementation complete on branch: ${branch}`);
    console.log(`Commits: ${implement.commits.length}`);

    // -----------------------------------------------------------------------
    // Phase 2: Review
    //
    // A second agent reviews only the diff introduced by this round, using
    // BASE_BRANCH (the previous finished branch) and BRANCH. It either
    // approves or makes corrections directly on the branch.
    // -----------------------------------------------------------------------
    await sandbox.run({
      name: "reviewer",
      maxIterations: 1,
      // Sandcastle 0.14.0 calls the pre-v2 OpenCode export command; see
      // mattpocock/sandcastle#1509. Re-enable once the upstream fix lands.
      agent: sandcastle.opencode(`${MODELS.review.name}#${MODELS.review.effort}`, {
        captureSessions: false,
      }),
      promptFile: "./.sandcastle/review-prompt.md",
      promptArgs: {
        BRANCH: branch,
        BASE_BRANCH: currentBase,
      },
    });

    console.log("\nReview complete.");
  } finally {
    closeResult = await sandbox.close();
  }

  if (closeResult?.preservedWorktreePath !== undefined) {
    throw new Error(
      `Worktree preserved at ${closeResult.preservedWorktreePath} because it has uncommitted changes. ` +
        `Refusing to chain '${branch}' from '${currentBase}'.`,
    );
  }

  // This round is clean. The next iteration starts where this one ended.
  currentBase = branch;
  lastFinishedBranch = branch;
  console.log(`Round finished. Next base: ${currentBase}`);
}

// ---------------------------------------------------------------------------
// Final merge
// ---------------------------------------------------------------------------

if (lastFinishedBranch === undefined) {
  console.log("\nNo completed rounds; base branch unchanged.");
} else {
  console.log(
    `\nMerging final branch ${lastFinishedBranch} into ${baseBranch}...`,
  );
  mergeFinalBranch(lastFinishedBranch, repoRoot);
}

console.log("\nAll done.");
