import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { text } from "node:stream/consumers";

const configPath = "/src/runtime-config.json";
const allowedMethods = ["GET", "POST", "PATCH", "DELETE"];

async function withLocal(command, { upstream = "", host = "" }, verify) {
  const env = {
    ...process.env,
    NICOKARA_API_UPSTREAM: upstream,
    NICOKARA_ALLOW_REMOTE_API: "false",
    NICOKARA_LOCAL_HOST: host,
    NICOKARA_LOCAL_PORT: "0",
    NO_COLOR: "1",
  };
  const child = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", command],
    {
      cwd: new URL("../../apps/web/", import.meta.url),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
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
        const match = output.match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve("http://127.0.0.1:" + match[1]);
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

// Connect on loopback using the Host and Origin a browser on the LAN would send.
async function lanRequest(origin, path, method = "GET", source) {
  const host = "atlas-dev.test:" + new URL(origin).port;
  const headers = { Host: host };
  if (method === "POST") headers.Origin = source ?? "http://" + host;
  const request = http.request(origin + path, { method, headers });
  const reply = once(request, "response");
  request.end();
  const [response] = await reply;
  return { status: response.statusCode, body: await text(response) };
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

await withLocal("preview", {}, async (origin) => {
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
  } else if (
    request.method === "POST" &&
    request.url === "/api/reports" &&
    request.headers.origin === "http://127.0.0.1:" + fixture.address().port
  ) {
    response.writeHead(201);
    response.end();
  } else {
    response.writeHead(404);
    response.end();
  }
});
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
const upstream = "http://127.0.0.1:" + fixture.address().port;
try {
  for (const [command, serving] of [
    ["preview", "build"],
    ["dev", "dev"],
  ]) {
    await withLocal(command, { upstream }, async (origin) => {
      for (const path of ["/", "/api/health"])
        assert.equal((await lanRequest(origin, path)).status, 403, path);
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
    await withLocal(command, { upstream, host: "0.0.0.0" }, async (origin) => {
      const page = await lanRequest(origin, "/");
      assert.equal(page.status, 200);
      assert.match(page.body, /<script\b[^>]*type="module"/);
      const health = await lanRequest(origin, "/api/health");
      assert.equal(health.status, 200);
      assert.equal(JSON.parse(health.body).serving, serving);
      assert.equal(
        (await lanRequest(origin, "/api/reports", "POST")).status,
        201,
      );
      assert.equal(
        (await lanRequest(origin, "/api/reports", "POST", "http://other.test"))
          .status,
        403,
      );
    });
  }
} finally {
  const done = once(fixture, "close");
  fixture.close();
  await done;
}

const builtConfig = JSON.parse(await readFile("dist" + configPath, "utf8"));
assert.deepEqual(builtConfig, { mode: "ecs", apiBase: "/api" });

console.log(
  "Local checks passed: isolated startup, explicit loopback proxy, built assets and same-origin API configuration.",
);
