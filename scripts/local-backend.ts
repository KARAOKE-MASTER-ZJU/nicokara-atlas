import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
loadEnvFile(fileURLToPath(new URL("../.env.server.local", import.meta.url)));
const url = new URL(process.env.DATABASE_URL || "");
if (
  !["postgres:", "postgresql:"].includes(url.protocol) ||
  !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
  !/^\/atlas_dev(?:_[a-z0-9_]+)?$/.test(url.pathname) ||
  url.search ||
  url.hash
)
  throw new Error(
    "Local backend requires a loopback atlas_dev database without query options",
  );
execSync("pnpm run build:server", {
  cwd: new URL("../", import.meta.url),
  stdio: "inherit",
});
const { main } = await import("#atlas-server/dist/main.js");
await main(process.argv.slice(2));
