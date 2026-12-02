import { createHash } from "node:crypto";
export const splitLlFansSingers = (name: string) => [
  ...new Set(
    String(name)
      .split("、")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
export const llFansSingerKey = (name: string) =>
  createHash("sha256").update(name).digest("hex").slice(0, 20);
