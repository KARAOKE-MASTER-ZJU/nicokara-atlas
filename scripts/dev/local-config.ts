import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { resolveLocalUpstream } from "./local-api-proxy.ts";
try {
  loadEnvFile(fileURLToPath(new URL("../../.env.local", import.meta.url)));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
export const localUpstream = resolveLocalUpstream();
export const localHost = process.env.NICOKARA_LOCAL_HOST?.trim() || "127.0.0.1";
export const localPort = Number(process.env.NICOKARA_LOCAL_PORT ?? 8787);
if (!Number.isInteger(localPort) || localPort < 0 || localPort > 65535)
  throw new Error("Invalid NICOKARA_LOCAL_PORT");
