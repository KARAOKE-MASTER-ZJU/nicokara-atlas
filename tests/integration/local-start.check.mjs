import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openTestDatabase } from "../helpers/database.mjs";

const configPath = "/src/runtime-config.json";
const allowedMethods = ["GET", "POST", "PATCH", "DELETE"];

async function withLocal(args, upstream, verify) {
  const env = {
    ...process.env,
    NICOKARA_API_UPSTREAM: upstream,
    NICOKARA_ALLOW_REMOTE_API: "false",
    NICOKARA_LOCAL_PORT: "0",
    NO_COLOR: "1",
  };
  const child = spawn(process.execPath, args, {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    errors = "";
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  try {
    const origin = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(Error("Local service did not become ready: " + errors)),
        15000,
      );
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        reject(Error("Local service exited " + code + ": " + errors));
      });
      child.stdout.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[0]);
        }
      });
    });
    await verify(origin);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
  }
}

async function headerConfig(origin, mode) {
  const response = await fetch(origin + configPath);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await response.json(), { mode, apiBase: "/api" });
}
async function builtAssets(origin) {
  const html = await (await fetch(origin + "/")).text();
  const urls = [
    ...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g),
  ].map((match) => match[1]);
  assert(
    urls.some((url) => url.endsWith(".js")) &&
      urls.some((url) => url.endsWith(".css")),
  );
  for (const url of [
    ...urls,
    "/icons/favicon.png",
    "/icons/apple-touch-icon.png",
    "/icons/police-filing.png",
  ]) {
    assert.equal(
      (await fetch(origin + url, { method: "HEAD" })).status,
      200,
      url,
    );
  }
  return urls;
}

await withLocal(["scripts/local-server.ts"], "", async (origin) => {
  const health = await (await fetch(origin + "/api/health")).json();
  assert.equal(health.localMode, "isolated");
  assert.equal(health.apiOrigin, "");
  await headerConfig(origin, "isolated");
  for (const method of allowedMethods) {
    const response = await fetch(origin + "/api/library", { method });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "LOCAL_API_DISABLED");
  }
  await builtAssets(origin);
});

const fixture = http.createServer((request, response) => {
  if (
    request.url === "/api/library?since=fixture" &&
    request.headers.origin === "http://127.0.0.1:" + fixture.address().port
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ version: "fixture", unchanged: true }));
  } else {
    response.writeHead(404);
    response.end();
  }
});
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
const upstream = "http://127.0.0.1:" + fixture.address().port;
try {
  for (const [args, serving] of [
    [["scripts/local-server.ts"], "build"],
    [["scripts/dev/start-vite.ts"], "dev"],
  ]) {
    await withLocal(args, upstream, async (origin) => {
      assert.equal(
        (await (await fetch(origin + "/api/health")).json()).serving,
        serving,
      );
      await headerConfig(origin, "ecs");
      const response = await fetch(origin + "/api/library?since=fixture");
      assert.deepEqual(await response.json(), {
        version: "fixture",
        unchanged: true,
      });
      assert.equal(
        (
          await fetch(origin + "/api/library", {
            headers: { Origin: "http://other.test" },
          })
        ).status,
        403,
      );
    });
  }
} finally {
  const done = once(fixture, "close");
  fixture.close();
  await done;
}

await mkdir("outputs", { recursive: true });
const scratch = await mkdtemp(path.join("outputs", "test-ecs-"));
try {
  const release = path.join(scratch, "release");
  const result = spawnSync(
    process.execPath,
    ["scripts/build/package-ecs.ts", release],
    { encoding: "utf8" },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const releaseRoot = await realpath(release);
  // 用发布包自身的入口核对源码已建好的库，验证包内迁移可以完整、原样地读回。
  const { migrateDatabase } = await import(
    pathToFileURL(path.join(releaseRoot, "server/dist/infra/db/migrations.js"))
      .href
  );
  const pool = await openTestDatabase();
  try {
    await migrateDatabase(pool, { readOnly: true });
  } finally {
    await pool.end();
  }
  const resolve = createRequire(path.resolve(release, "package.json")).resolve;
  const { dependencies } = JSON.parse(
    await readFile(path.join(release, "package.json"), "utf8"),
  );
  for (const name of Object.keys(dependencies)) {
    const entry = await realpath(resolve(name));
    const relative = path.relative(
      path.join(releaseRoot, "node_modules"),
      entry,
    );
    assert(
      !path.isAbsolute(relative) && !relative.startsWith(".."),
      `${name} must resolve from the release, not the workspace`,
    );
  }
  const built = await readFile(path.join("dist", configPath), "utf8");
  const deployed = await readFile(
    path.join(release, "dist", configPath),
    "utf8",
  );
  assert.deepEqual(JSON.parse(built), { mode: "isolated", apiBase: "/api" });
  assert.deepEqual(JSON.parse(deployed), { mode: "ecs", apiBase: "/api" });
  const index = await readFile("dist/index.html");
  assert((await readFile(path.join(release, "dist/index.html"))).equals(index));
  for (const [, url] of index
    .toString()
    .matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
    const original = await readFile(path.join("dist", url));
    assert((await readFile(path.join(release, "dist", url))).equals(original));
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}

console.log(
  "Local checks passed: isolated startup, explicit loopback proxy in development and build, and replaceable ECS runtime settings.",
);
