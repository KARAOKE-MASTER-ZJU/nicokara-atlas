import { addDisc } from "#atlas-server/dist/modules/metadata/sources/fuji/review/catalog-scan.js";
import { addTrack } from "#atlas-server/dist/modules/metadata/sources/fuji/catalog.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyCatalog,
  projects,
} from "#atlas-server/dist/domains/metadata/rules/model.js";
import { robotsPolicy } from "#atlas-server/dist/modules/metadata/collection/access-policy.js";
import { HttpClient } from "#atlas-server/dist/modules/metadata/collection/http-client.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, relative, sep } from "node:path";
import {
  validateCatalog,
  previewLibrary,
  importMetadata,
} from "#atlas-server/dist/domains/metadata/metadata.js";

const p = projects[2],
  at = "2026-10-07T00:00:00Z";
const song = {
  name: "原文♪",
  song_id: 1,
  music_type: "cg",
  link: "https://fujiwarahaji.me/music/cg/1",
};
const person = (id) => ({
  name: `演唱者${id}`,
  tax_id: id,
  type: "idol",
  link: `https://fujiwarahaji.me/idol/${id}`,
});
const disc = (id, members, extra = {}) => ({
  tax_id: id,
  type: "disc",
  setlist: true,
  link: `https://fujiwarahaji.me/disc/${id}`,
  song: [{ ...song, member: members, ...extra }],
});
test("same singer across releases merges, another singer remains separate, offvocal excluded", () => {
  const c = emptyCatalog();
  addTrack(c, p, song, at);
  addDisc(c, p, disc(1, [person(1)]), at);
  addDisc(c, p, disc(2, [person(1)]), at);
  addDisc(c, p, disc(3, [person(2)]), at);
  addDisc(c, p, disc(4, [person(1)], { flag: ["offvocal"] }), at);
  assert.equal(c.versions.length, 2);
  assert.equal(c.versions[0].sources.length, 2);
  validateCatalog(c);
  addDisc(c, p, disc(1, [person(1)]), at);
  assert.equal(c.versions[0].sources.length, 2);
});
test("aggregated disc and text credits remain pending; null language and original status stay unknown", () => {
  const c = emptyCatalog();
  addTrack(c, p, song, at);
  addDisc(c, p, { ...disc(1, [person(1), person(2)]), setlist: false }, at);
  addDisc(c, p, disc(2, [person(1)], { member_text: "unresolved credit" }), at);
  assert.equal(c.versions.length, 0);
  assert.equal(c.reviews.length, 2);
  assert.equal(c.tracks[0].language, null);
  assert.equal(c.tracks[0].songType, null);
});
test("credit conflicts and ambiguous title duplicates require review", () => {
  const c = emptyCatalog();
  addTrack(c, p, song, at);
  addTrack(c, p, { ...song, song_id: 2 }, at);
  addDisc(c, p, disc(1, [person(1)]), at);
  addDisc(c, p, disc(1, [person(2)]), at);
  assert.equal(c.versions.length, 1);
  assert.equal(c.reviews.length, 2);
});
test("preview retains all manually maintained records and detects existing title match", () => {
  const c = emptyCatalog();
  addTrack(c, p, song, at);
  const original = {
    tracks: [
      {
        id: "manual",
        title: song.name,
        aliases: [],
        note: "manual",
        tagIds: [],
      },
    ],
    versions: [],
    tags: [],
    videos: [],
  };
  const preview = previewLibrary(c, original);
  assert.deepEqual(preview.library.tracks[0], original.tracks[0]);
  assert.equal(preview.reviews.length, 1);
  assert.equal(preview.library.tracks[1].importReview.status, "pending");
});
test("robots specific agents, wildcard rules, longest allow and delay", () => {
  const policy = robotsPolicy(
    "User-agent: *\nDisallow: /private*\nAllow: /private/public\nCrawl-delay: 2\nUser-agent: OtherBot\nDisallow: /",
  );
  assert.equal(policy.allowed("https://llwiki.org/private/x"), false);
  assert.equal(policy.allowed("https://llwiki.org/private/public/x"), true);
  assert.equal(policy.allowed("https://llwiki.org/api.php"), true);
  assert.equal(policy.delay, 2000);
  assert.throws(() => robotsPolicy("<html>challenge</html>"));
});
test("database importer commits atomically, updates only source fields, rolls back failures", async () => {
  const c = emptyCatalog();
  addTrack(c, p, song, at);
  addDisc(c, p, disc(1, [person(1)]), at);
  const queries = [],
    client = {
      query: async (sql, values) => {
        queries.push({ sql, values });
        return { rows: [] };
      },
      release() {},
    };
  await importMetadata({ connect: async () => client }, c);
  assert.equal(queries[0].sql, "BEGIN");
  assert.equal(queries.at(-1).sql, "COMMIT");
  assert.ok(queries.some((q) => q.sql.includes("metadata_version_performers")));
  assert.ok(
    queries.every(
      (q) => !q.sql.includes("manual_data") && !q.sql.includes("library_state"),
    ),
  );
  client.query = async (sql) => {
    queries.push({ sql });
    if (sql.includes("INSERT")) throw new Error("db unavailable");
  };
  await assert.rejects(importMetadata({ connect: async () => client }, c));
  assert.equal(queries.at(-1).sql, "ROLLBACK");
});
test("HTTP caches successful metadata, rejects foreign sources and does not retry 403", async () => {
  const root = resolve("outputs/metadata-test");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "atlas-metadata-"));
  const previousFetch = globalThis.fetch;
  let requests = 0;
  assert(
    !relative(root, directory).split(sep).includes(".."),
    "Test cleanup stays in workspace",
  );
  try {
    const client = new HttpClient(directory, { delay: 0 });
    client.access.policies.set("https://llwiki.org", {
      delay: 0,
      allowed: () => true,
    });
    globalThis.fetch = async () => {
      requests++;
      return new Response('{"value":1}', { status: 200 });
    };
    const url = "https://llwiki.org/api.php?action=query";
    assert.equal((await client.request(url)).data.value, 1);
    assert.equal((await client.request(url)).cached, true);
    assert.equal(requests, 1);
    await assert.rejects(
      client.request("https://example.org/api"),
      /allowlist/,
    );
    globalThis.fetch = async () => {
      requests++;
      return new Response("challenge", { status: 403 });
    };
    await assert.rejects(client.request(url, { force: true }), /403/);
    assert.equal(requests, 2);
  } finally {
    globalThis.fetch = previousFetch;
    await rm(directory, { recursive: true, force: true });
  }
});

test("two database provenance and vocalist entities remain relational; missing vocalist is rejected", async () => {
  const best = {
    id: "bestdori:music:1",
    source: "bestdori",
    sourceId: "music:1",
    url: "https://bestdori.com/info/songs/1",
    collectedAt: at,
  };
  const moe = {
    id: "moenotes:music:1",
    source: "moenotes",
    sourceId: "music:1",
    url: "https://bdon.moe/music/1",
    collectedAt: at,
  };
  const c = {
    schemaVersion: 1,
    projects: [
      {
        id: "bang-dream",
        name: "BanG Dream!",
        source: "bestdori",
        sources: ["bestdori", "moenotes"],
      },
    ],
    tracks: [
      {
        id: "song",
        projectId: "bang-dream",
        source: best,
        sources: [best, moe],
      },
    ],
    performers: [
      { id: "band", projectId: "bang-dream", source: best },
      { id: "vocalist", projectId: "bang-dream", source: moe },
    ],
    versions: [
      {
        id: "version",
        trackId: "song",
        projectId: "bang-dream",
        performerIds: ["band"],
        vocalistIds: ["vocalist"],
        sources: [best, moe],
      },
    ],
    reviews: [],
  };
  validateCatalog(c);
  const links = [],
    client = {
      query: async (sql, values) => {
        if (sql.startsWith("INSERT INTO metadata_version_performers"))
          links.push(values);
        return { rows: [] };
      },
      release() {},
    };
  await importMetadata({ connect: async () => client }, c);
  assert.deepEqual(links, [
    ["version", "band"],
    ["version", "vocalist"],
  ]);
  c.versions[0].vocalistIds = ["unknown"];
  assert.throws(() => validateCatalog(c), /vocalist association/);
});
