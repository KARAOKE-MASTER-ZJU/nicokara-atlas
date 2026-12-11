import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
interface WorkflowEvent {
  before?: string;
  after?: string;
  pull_request?: { base?: { sha?: string }; head?: { sha?: string } };
}

// Only prose is eligible: operational docs, skills and runtime manifests stay full.
export function isDocumentationOnly(files: readonly string[]) {
  return (
    files.length > 0 &&
    files.every(
      (file) =>
        file === "README.md" ||
        file === "DEVELOP.md" ||
        /^docs\/.*\.md$/i.test(file),
    )
  );
}

export function changedFiles(
  event: WorkflowEvent,
  eventName: string | undefined,
  git = (args: string[]) => execFileSync("git", args, { encoding: "utf8" }),
) {
  if (eventName === "workflow_dispatch") return null;
  const base =
    eventName === "pull_request" ? event.pull_request?.base?.sha : event.before;
  const head =
    eventName === "pull_request" ? event.pull_request?.head?.sha : event.after;
  if (!base || !head || /^0+$/.test(base) || /^0+$/.test(head)) return null;
  try {
    const range =
      eventName === "pull_request" ? `${base}...${head}` : `${base}..${head}`;
    return git(["diff", "--name-only", "--no-renames", "-z", range])
      .split("\0")
      .filter(Boolean);
  } catch {
    // Missing history or an unknown comparison must never skip checks.
    return null;
  }
}

if (import.meta.main) {
  const event: WorkflowEvent = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH!, "utf8"),
  );
  const files = changedFiles(event, process.env.GITHUB_EVENT_NAME);
  const docsOnly = files !== null && isDocumentationOnly(files);
  appendFileSync(process.env.GITHUB_OUTPUT!, `docs_only=${docsOnly}\n`);
  console.log(
    docsOnly
      ? "Documentation only: repository safety checks required."
      : "Full checks required.",
  );
}
