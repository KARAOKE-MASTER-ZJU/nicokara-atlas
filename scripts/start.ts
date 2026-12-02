import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { localPort, localUpstream } from "./dev/local-config.ts";
const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const result = spawnSync(process.execPath, ["scripts/build.ts"], {
  cwd: root,
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
const origin = "http://127.0.0.1:" + localPort;
interface LocalHealth {
  service?: string;
  frontend?: string;
  serving?: string;
  localMode?: string;
  apiOrigin?: string;
}
let health: LocalHealth | undefined;
try {
  const response = await fetch(origin + "/api/health", {
    signal: AbortSignal.timeout(1500),
  });
  health = (await response.json()) as LocalHealth;
} catch {
  /* No local server yet. */
}
if (health?.service === "nicokara-atlas") {
  if (
    health.frontend !== "vue" ||
    health.serving !== "build" ||
    health.localMode !== (localUpstream ? "proxy" : "isolated") ||
    health.apiOrigin !== localUpstream
  ) {
    throw new Error(
      "An older service or different configuration is using " +
        origin +
        ". Stop that service, then run pnpm start again.",
    );
  }
  console.log("Local service already running: " + origin);
} else {
  await import("./local-server.ts");
}
