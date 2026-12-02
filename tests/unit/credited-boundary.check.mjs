import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareNewResourceParts } from "@atlas/shared/rules/new-resource-rules";
test("actual LL karaoke titles accept both vocal pages using known credits", () => {
  for (const [song, artist, title] of [
    [
      "僕らのLIVE 君とのLIFE",
      "μ's",
      "【 カラオケ 】【 μ's 】《LoveLive!》僕らのLIVE 君とのLIFE μ's 一单 ( On Vocal & Off Vocal )",
    ],
    [
      "Love marginal",
      "Printemps",
      "【 カラオケ 】【 μ's 】【妮姬】Love marginal 小组Printemps 一单曲 （ On Vocal & Off Vocal）",
    ],
  ])
    assert.equal(
      prepareNewResourceParts(
        song,
        {
          bvid: "BVtest",
          title,
          parts: [
            { page: 1, part: "On Vocal" },
            { page: 2, part: "Off Vocal" },
          ],
        },
        null,
        [artist],
      ).length,
      2,
    );
});
test("unknown credits, extended names, medleys and different versions remain rejected", () => {
  for (const title of [
    "【カラオケ】Love marginal Else 一单",
    "【カラオケ】Love marginal Returns Printemps 一单",
    "【カラオケ】Love marginal Printemps Acoustic",
    "【カラオケ】Love marginal Printemps + Snow halation",
  ])
    assert.equal(
      prepareNewResourceParts(
        "Love marginal",
        { bvid: "BVtest", title },
        null,
        ["Printemps"],
      ).length,
      0,
    );
  assert.equal(
    prepareNewResourceParts(
      "Love marginal",
      { bvid: "BVtest", title: "Love marginal Printemps 一单" },
      null,
      ["Printemps"],
    ).length,
    0,
  );
});
test("isolated prefix brackets are tolerated while stray text and version suffixes remain rejected", () => {
  const song = "sweet&sweet holiday";
  const title =
    "【 カラオケ 】】【 μ's 】sweet&sweet holiday Printemps (On Vocal)";
  assert.equal(
    prepareNewResourceParts(
      song,
      { bvid: "BV18hiQBSEaP", title, parts: [{ page: 1, part: "" }] },
      null,
      ["Printemps"],
    ).length,
    1,
  );
  for (const altered of [
    title.replace("】】", "】其他】"),
    title.replace("Printemps", "Unknown"),
    title.replace("(On Vocal)", "Acoustic"),
    title.replace("holiday", "holiday Returns"),
  ])
    assert.equal(
      prepareNewResourceParts(
        song,
        { bvid: "BVtest", title: altered, parts: [{ page: 1, part: "" }] },
        null,
        ["Printemps"],
      ).length,
      0,
    );
});

test("Bandori project suffix accepts the full song and both vocal pages without accepting other arrangements", () => {
  const item = {
    bvid: "BV1Yeam6TEFT",
    title:
      "【 カラオケ 】【Poppin'Party】前へススメ！ BanG_Dream! （On Vocal & Off Vocal)",
    parts: [
      { page: 1, part: "On Vocal" },
      { page: 2, part: "Off Vocal" },
    ],
  };
  assert.equal(
    prepareNewResourceParts("前へススメ！", item, null, ["Poppin'Party"])
      .length,
    2,
  );
  assert.equal(
    prepareNewResourceParts(
      "前へススメ！",
      { ...item, title: item.title + " Acoustic" },
      null,
      ["Poppin'Party"],
    ).length,
    0,
  );
});

test("ordinal release prefixes, project blocks, CJK Latin spacing and TV insert-song labels match complete names", () => {
  for (const [name, title] of [
    [
      "天下トーイツA to Z☆",
      "【 カラオケ 】【Pastel*Pales 】4th单曲 天下トーイツ A to Z☆ BanG_Dream! （On Vocal & Off Vocal)",
    ],
    [
      "START:DASH!!",
      "【 カラオケ 】【 μ's 】《LoveLive!》START:DASH!! TV动画第一季插曲 ( On Vocal & Off Vocal )",
    ],
    [
      "Dancing stars on me!",
      "【 カラオケ 】【 μ's 】《LoveLive!》Dancing stars on me TV动画第二季插曲 ( On Vocal & Off Vocal )",
    ],
  ]) {
    const item = {
      bvid: "BVtest",
      title,
      parts: [
        { page: 1, part: "On Vocal" },
        { page: 2, part: "Off Vocal" },
      ],
    };
    assert.equal(prepareNewResourceParts(name, item).length, 2);
    assert.equal(
      prepareNewResourceParts(name, { ...item, title: title + " Acoustic" })
        .length,
      0,
    );
  }
});
