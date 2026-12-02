import test from "node:test";
import assert from "node:assert/strict";
import { exactHomonymGroups } from "../../scripts/legacy/exact-homonyms.mjs";

test("strict same-title matching preserves case punctuation whitespace and Unicode distinctions", () => {
  const titles = [
    "ALIVE",
    "ALIVE",
    "Alive",
    "alive",
    "A!",
    "A！",
    "A! ",
    " A!",
    "A?",
    "A",
    "é",
    "e\u0301",
  ];
  const tracks = titles.map((title, i) => ({ id: String(i), title }));
  assert.deepEqual(
    exactHomonymGroups(tracks).map((g) => ({
      title: g.title,
      ids: g.tracks.map((t) => t.id),
    })),
    [{ title: "ALIVE", ids: ["0", "1"] }],
  );
  assert.deepEqual(
    tracks.map((t) => t.title),
    titles,
  );
});
