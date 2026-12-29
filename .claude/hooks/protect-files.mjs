// Refuses Claude's direct edits to files that must only change through their own tool.
// Called by: the PreToolUse hook in .claude/settings.json, with the tool call as JSON on stdin.
// Exit 2 blocks the call and shows stderr to Claude. It does not see edits made by shell commands.
import { execFileSync } from "node:child_process";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Why a file (repo-relative, forward slashes) may not be edited directly, or null. */
function refusal(path) {
  const p = path.toLowerCase(); // Windows paths ignore case
  const name = p.split("/").pop();
  if (name.startsWith(".env.keys")) return "it holds the private key for server/.env. Only the user changes it.";
  if (p === "server/.env") return "it is encrypted, and Git hides changes to it (skip-worktree). Use: dotenvx set KEY value -f server/.env";
  if (name === "package-lock.json" || name === "cargo.lock") return "lock files change only through npm or cargo.";
  if (p.startsWith("server/drizzle/") && tracked(path)) return "a committed migration may already have run. Change server/server/db/schema.ts and run npm run db:generate for a new one.";
  return null;
}

/** Whether Git tracks the file. A migration that isn't committed yet may still be edited. */
function tracked(path) {
  return execFileSync("git", ["-C", REPO, "ls-files", "--", `:(icase)${path}`], { encoding: "utf8" }).trim() !== "";
}

try {
  let json = "";
  for await (const chunk of process.stdin) json += chunk;
  const call = JSON.parse(json);
  const file = call.tool_input?.file_path;
  if (file) {
    const path = relative(REPO, resolve(call.cwd ?? REPO, file)).replaceAll("\\", "/");
    const why = refusal(path);
    if (why) {
      console.error(`Blocked: ${path} can't be edited directly: ${why}`);
      process.exitCode = 2;
    }
  }
} catch (e) {
  // Any other exit code would let the edit through.
  console.error(`Blocked: the file protection hook failed: ${e.message}`);
  process.exitCode = 2;
}
