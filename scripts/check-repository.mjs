import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync, readlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";

const maximumFileBytes = 50 * 1024 * 1024;
const forbidden =
  /(?:^|\/)(?:node_modules|dist|outputs|archives|backups|credentials|secrets|\.pnpm-store|\.tools|\.cache|\.codex|\.agents|\.aws|\.workbench|\.ssh)(?:\/|$)|(?:\.pem|\.key|\.pfx|\.p12|\.dpapi|\.dump|\.backup|\.sqlite\d*|\.db|\.log|\.zip|\.tar\.gz)$/i;
const privateDataFiles = new Set([
  "src/imported-data.json",
  "apps/web/src/data/imported-data.json",
  "apps/web/data/imported-data.json",
  "apps/web/data/sample-library.json",
  "tests/fixtures/published-library.json",
]);
const patterns = [
  ["private key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  [
    "access token",
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|LTAI[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16})/,
  ],
  ["JWT", /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{20,}/],
];
const splitNull = (text) => text.split("\0").filter(Boolean);

export function checkRepository({
  cwd = process.cwd(),
  worktree = true,
  staged = true,
  range,
  allHistory = false,
  head = "HEAD",
} = {}) {
  const git = (args, options = {}) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
      ...options,
    });
  cwd = git(["rev-parse", "--show-toplevel"]).trim();
  const errors = new Set(),
    objects = new Map();
  let files = 0,
    total = 0,
    commits = 0;
  const inspectPath = (file, label) => {
    files++;
    if (
      forbidden.test(file) ||
      (/(?:^|\/)\.env(?:\.|$)/.test(file) && !file.endsWith(".example"))
    )
      errors.add(`${label}: local/private artifact`);
  };
  const inspectBody = (file, label, body) => {
    if (body.includes(0)) return;
    for (const [i, line] of body.toString("utf8").split("\n").entries())
      for (const [name, pattern] of patterns)
        if (pattern.test(line))
          errors.add(`${label}:${i + 1}: possible ${name} (value hidden)`);
    if (privateDataFiles.has(file)) {
      const walk = (value) => {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
          if (
            /^(?:users|profiles|sessions|password|password_hash|email|cookie|access_token|refresh_token|favorites|actor_id|actor_name)$/i.test(
              key,
            )
          )
            errors.add(`${label}: unexpected private-data field ${key}`);
          walk(child);
        }
      };
      try {
        walk(JSON.parse(body.toString("utf8")));
      } catch {
        errors.add(`${label}: invalid JSON`);
      }
    }
  };
  const addObject = (file, label, oid, type = "blob") => {
    inspectPath(file, label);
    if (type !== "blob") {
      errors.add(`${label}: unsupported Git object ${type}`);
      return;
    }
    const entries = objects.get(oid) || [];
    entries.push({ file, label });
    objects.set(oid, entries);
  };
  if (worktree || staged) {
    for (const file of splitNull(
      git(["ls-files", "--cached", "--ignored", "--exclude-standard", "-z"]),
    ))
      errors.add(`${file}: ignored file is still tracked/staged`);
  }
  if (worktree) {
    for (const file of new Set(
      splitNull(
        git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]),
      ),
    )) {
      const label = `worktree ${file}`;
      let stat;
      try {
        stat = lstatSync(`${cwd}/${file}`);
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      inspectPath(file, label);
      total += stat.size;
      if (stat.size > maximumFileBytes) {
        errors.add(`${label}: exceeds 50 MiB`);
        continue;
      }
      if (!stat.isFile() && !stat.isSymbolicLink()) {
        errors.add(`${label}: unsupported filesystem entry`);
        continue;
      }
      inspectBody(
        file,
        label,
        stat.isSymbolicLink()
          ? Buffer.from(readlinkSync(`${cwd}/${file}`))
          : readFileSync(`${cwd}/${file}`),
      );
    }
  }
  if (staged) {
    for (const entry of splitNull(git(["ls-files", "--stage", "-z"]))) {
      const tab = entry.indexOf("\t"),
        [mode, oid, stage] = entry.slice(0, tab).split(" "),
        file = entry.slice(tab + 1);
      if (stage !== "0") {
        errors.add(`index ${file}: unresolved merge`);
        continue;
      }
      addObject(
        file,
        `index ${file}`,
        oid,
        mode === "160000" ? "commit" : "blob",
      );
    }
  }
  if (range || allHistory) {
    if (git(["rev-parse", "--is-shallow-repository"]).trim() === "true")
      throw new Error(
        "History scan requires complete Git history; fetch with --unshallow first",
      );
    const revision = (ref) =>
      git([
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${ref}^{commit}`,
      ]).trim();
    let revisions;
    if (range) {
      const match = /^(.+?)\.\.([^.].*)$/.exec(range);
      if (!match || match[1].includes("..") || match[2].includes(".."))
        throw new Error("Use --range <base>..<head>");
      revisions = `${revision(match[1])}..${revision(match[2])}`;
    } else revisions = revision(head);
    const ids = git(["rev-list", revisions, "--"])
      .trim()
      .split("\n")
      .filter(Boolean);
    commits = ids.length;
    // Inspect every commit snapshot, including merge resolutions and files removed
    // by later commits. Read shared blob contents only once per object ID.
    for (const id of ids) {
      for (const entry of splitNull(git(["ls-tree", "-r", "-z", id]))) {
        const tab = entry.indexOf("\t"),
          [, type, oid] = entry.slice(0, tab).split(" "),
          file = entry.slice(tab + 1);
        addObject(file, `commit ${id.slice(0, 12)} ${file}`, oid, type);
      }
    }
  }
  if (objects.size) {
    const metadata = git(["cat-file", "--batch-check"], {
      input: [...objects.keys()].join("\n") + "\n",
    })
      .trim()
      .split("\n");
    let batch = [],
      batchBytes = 0;
    const flush = () => {
      if (!batch.length) return;
      const data = git(["cat-file", "--batch"], {
        input: batch.map((item) => item.oid).join("\n") + "\n",
        encoding: null,
        maxBuffer: batchBytes + batch.length * 256 + 1024,
      });
      let offset = 0;
      for (const { oid, size } of batch) {
        const end = data.indexOf(10, offset);
        if (data.subarray(offset, end).toString() !== `${oid} blob ${size}`)
          throw new Error("Unexpected Git blob response");
        const body = data.subarray(end + 1, end + 1 + size);
        offset = end + size + 2;
        for (const { file, label } of objects.get(oid))
          inspectBody(file, label, body);
      }
      batch = [];
      batchBytes = 0;
    };
    for (const row of metadata) {
      const [oid, type, sizeText] = row.split(" "),
        size = Number(sizeText);
      if (type !== "blob" || !Number.isSafeInteger(size))
        throw new Error("Cannot read Git blob metadata");
      total += size;
      if (size > maximumFileBytes) {
        for (const { label } of objects.get(oid))
          errors.add(`${label}: exceeds 50 MiB`);
        continue;
      }
      if (batchBytes + size > 16 * 1024 * 1024) flush();
      batch.push({ oid, size });
      batchBytes += size;
    }
    flush();
  }
  return { errors: [...errors], files, bytes: total, commits };
}

export function checkOptions(args, env = process.env) {
  if (!args.length) return {};
  if (args.length === 1 && args[0] === "--staged")
    return { worktree: false, staged: true };
  if (args.length === 1 && args[0] === "--worktree")
    return { worktree: true, staged: false };
  if (args.length === 1 && args[0] === "--all-history")
    return { worktree: false, staged: false, allHistory: true };
  if (args.length === 2 && args[0] === "--range")
    return { worktree: false, staged: false, range: args[1] };
  if (args.length === 1 && args[0] === "--ci") {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const base =
      env.GITHUB_EVENT_NAME === "pull_request"
        ? event.pull_request?.base?.sha
        : event.before;
    const head =
      env.GITHUB_EVENT_NAME === "pull_request"
        ? event.pull_request?.head?.sha
        : event.after;
    if (base && head && !/^0+$/.test(base) && !/^0+$/.test(head))
      return { range: `${base}..${head}` };
    return {
      allHistory: true,
      head: head && !/^0+$/.test(head) ? head : "HEAD",
    };
  }
  throw new Error(
    "Usage: check-repository.mjs [--staged | --worktree | --range <base>..<head> | --all-history | --ci]",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = checkRepository(checkOptions(process.argv.slice(2)));
    if (result.errors.length) {
      console.error(result.errors.join("\n"));
      process.exitCode = 1;
    } else
      console.log(
        `Repository check passed: ${result.files} file snapshots, ${result.commits} commits, ${(result.bytes / 1024 / 1024).toFixed(2)} MiB; no known secret patterns. Review new data manually before every push.`,
      );
  } catch (error) {
    // Native command errors can contain buffers; never print them or file contents.
    console.error(
      error.status !== undefined
        ? "Repository check failed: Git history or objects could not be read."
        : error.message,
    );
    process.exitCode = 1;
  }
}
