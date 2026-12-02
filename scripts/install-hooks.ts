import { existsSync } from "node:fs";

// Production-only installations can have a checkout but no development dependencies.
if (
  existsSync(".git") &&
  existsSync("node_modules/husky") &&
  process.env.NODE_ENV !== "production" &&
  process.env.CI !== "true" &&
  process.env.HUSKY !== "0"
) {
  const { default: install } = await import("husky");
  const error = install();
  if (error) throw new Error(error);
}
