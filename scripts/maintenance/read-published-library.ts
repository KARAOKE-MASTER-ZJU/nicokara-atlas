import { mkdir, writeFile } from "node:fs/promises";
const origin = new URL(process.argv[2] || "https://nicokara-atlas.com");
if (!["http:", "https:"].includes(origin.protocol))
  throw new Error("Expected HTTP(S) origin");
const response = await fetch(new URL("/api/library", origin), {
  signal: AbortSignal.timeout(60000),
});
if (!response.ok) throw new Error("Library read failed: " + response.status);
const state = (await response.json()) as {
    version?: string;
    data?: {
      tracks?: unknown[];
      versions?: unknown[];
      videos?: unknown[];
      tags?: unknown[];
    };
  },
  data = state?.data;
if (!data?.tracks || !data?.versions || !data?.videos || !data?.tags)
  throw new Error("No published library");
await mkdir("outputs", { recursive: true });
await writeFile("outputs/library-snapshot.json", JSON.stringify(data));
console.log(
  JSON.stringify({
    version: state.version,
    tracks: data.tracks.length,
    videos: data.videos.length,
    versions: data.versions.length,
    snapshot: "outputs/library-snapshot.json",
  }),
);
