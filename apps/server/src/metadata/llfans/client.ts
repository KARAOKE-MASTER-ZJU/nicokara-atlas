import type { GraphQLResponse } from "./types.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { ENDPOINT } from "./endpoint.js";
export const root = process.env.LLFANS_OUT || "outputs/llfans";
let last = 0;
export async function request<T>(
  name: string,
  query: string,
  variables: Record<string, unknown> = {},
  refresh = false,
): Promise<GraphQLResponse<T>> {
  await mkdir(root + "/raw/requests", { recursive: true });
  const key = createHash("sha256")
    .update(JSON.stringify({ endpoint: ENDPOINT, query, variables }))
    .digest("hex")
    .slice(0, 20);
  const file = `${root}/raw/requests/${name}-${key}.json`;
  try {
    const cached: {
      status: number;
      response?: GraphQLResponse<T>;
      collectedAt: string;
    } = JSON.parse(await readFile(file, "utf8"));
    if (
      cached.status === 200 &&
      cached.response?.data &&
      !cached.response.errors &&
      Date.now() - Date.parse(cached.collectedAt) < 86400000 &&
      !refresh
    )
      return cached.response;
  } catch {}
  await new Promise((r) =>
    setTimeout(r, Math.max(0, 1000 - (Date.now() - last))),
  );
  last = Date.now();
  const r = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(120000),
  });
  const body = await r.text();
  let response: GraphQLResponse<T> | undefined;
  try {
    response = JSON.parse(body);
  } catch {}
  await writeFile(
    file,
    JSON.stringify(
      {
        endpoint: ENDPOINT,
        collectedAt: new Date().toISOString(),
        query,
        variables,
        status: r.status,
        response: response ?? body,
      },
      null,
      2,
    ),
  );
  if (!r.ok || !response || /captcha|access denied|Just a moment/i.test(body))
    throw Error(`Access stopped: HTTP ${r.status}; ${body.slice(0, 200)}`);
  return response;
}
export async function main(args: readonly string[]) {
  if (args[0] !== "probe") return;
  const query = args[1];
  console.log(
    JSON.stringify(
      await request("field-probe", query, {}, args.includes("--refresh")),
      null,
      2,
    ),
  );
}

if (import.meta.main) await main(process.argv.slice(2));
