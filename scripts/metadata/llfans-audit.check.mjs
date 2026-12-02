import { ENDPOINT } from "#atlas-server/dist/modules/metadata/sources/llfans/graphql.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  duplicateTitles,
  auditLlFans,
} from "#atlas-server/dist/modules/metadata/sources/llfans/review/audit.js";
import { graphql } from "#atlas-server/dist/modules/metadata/sources/llfans/review/reference-download.js";
const song = (id, title = "Same", performer = "Singer") => ({
  song_id: String(id),
  title,
  performer: { name: performer },
  version_id: String(id),
  series: [{ id: "1" }],
});
test("GraphQL requests use the current website endpoint and retain error handling", async () => {
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://ll-fans.jp/api/graphql");
    assert.equal(url, ENDPOINT);
    assert.equal(options.method, "POST");
    return new Response(JSON.stringify({ data: { __typename: "Query" } }));
  };
  assert.equal(
    (await graphql("Probe", "query { __typename }", {}, fetchImpl)).data
      .__typename,
    "Query",
  );
  await assert.rejects(
    graphql(
      "Probe",
      "query { __typename }",
      {},
      async () => new Response("unavailable", { status: 503 }),
    ),
    /HTTP 503/,
  );
});
test("exact duplicates and normalized candidates are separate and do not merge records", () => {
  const items = [
    { id: "1", title: "Same" },
    { id: "2", title: "Same" },
    { id: "3", title: "Ｓａｍｅ " },
    { id: "4", title: "Same!" },
  ];
  const before = JSON.stringify(items),
    r = duplicateTitles(items);
  assert.equal(r.exact.length, 1);
  assert.equal(r.exact[0].items.length, 2);
  assert.equal(r.similar.length, 1);
  assert.equal(r.similar[0].items.length, 3);
  assert.equal(JSON.stringify(items), before);
});
test("source changes, manually missing records and cross-project titles are distinguished", () => {
  const previous = [song(1), song(2, "Deleted"), song(3, "Gone")];
  const selected = [
    song(1, "Same", "Changed singer"),
    song(2, "Deleted"),
    song(4, "New"),
  ];
  const library = {
    tracks: [
      {
        id: "manual-merged",
        additionalIds: ["llfans:track:1"],
        title: "Same",
        tagIds: [],
      },
      { id: "another-project", title: "Same", tagIds: [] },
    ],
    versions: [],
    tags: [],
    videos: [],
  };
  const before = JSON.stringify(library),
    r = auditLlFans(selected, library, previous);
  assert.equal(r.changes.newSourceSongs[0].id, "4");
  assert.equal(r.changes.sourceMissing[0].id, "3");
  assert.deepEqual(r.changes.sourceUpdates[0].fields, ["performer"]);
  assert.equal(
    r.changes.missingInLibrary.find((s) => s.id === "2").previouslyImported,
    true,
  );
  assert.equal(
    r.changes.missingInLibrary.find((s) => s.id === "4").previouslyImported,
    false,
  );
  assert.equal(r.changes.crossTitleMatches[0].candidates.length, 1);
  assert.equal(r.changes.crossTitleMatches[0].linkedTrackId, "manual-merged");
  assert.equal(JSON.stringify(library), before);
});
