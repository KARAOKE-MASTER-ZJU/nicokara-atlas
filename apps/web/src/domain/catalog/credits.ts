import type { Song, SongVersion, Tag } from "./model.ts";

const bandoriBand =
  /^(?:Poppin['’]Party|Afterglow|Pastel[＊*✽]Palettes|Roselia|ハロー、ハッピーワールド[！!]|RAISE A SUILEN|Morfonica|MyGO!!!!!|Ave Mujica)(?=$|\s*[×·]|\s+cover$)/;

export function performerCredits(
  song: Song,
  versions: readonly SongVersion[],
  tags: ReadonlyMap<string, Tag>,
) {
  const bandoriCover = song.tagIds.some(
    (id) => id === "bandori-cover" || tags.get(id)?.name === "邦多利翻唱",
  );
  function annotate(name: string) {
    return bandoriCover && bandoriBand.test(name) && !/\bcover$/i.test(name)
      ? name + " cover"
      : name;
  }

  const names = new Set<string>();
  for (const version of versions) {
    const display = version.displayName;
    const credits = version.tagIds
      .map((id) =>
        id.startsWith("performer-") ? tags.get(id)?.name : undefined,
      )
      .filter((name): name is string => Boolean(name));
    if (version.bandoriCoverSource)
      names.add(display.replace(/\s+cover$/i, "") + " cover");
    else {
      const belongsToGroup =
        credits.length &&
        ["、", " × ", " · "].some(
          (separator) => credits.join(separator) === display,
        );
      const performers = belongsToGroup
        ? credits
        : bandoriBand.test(display)
          ? [display]
          : display.split("、");
      for (const name of performers.map((item) => item.trim()).filter(Boolean))
        names.add(annotate(name));
    }
  }
  for (const version of versions) {
    for (const credit of version.bandoriCoverCredits ?? [])
      names.add(credit.performerNames.join("、") + " cover");
  }

  const originals = [...names].filter((name) => !/\scover$/i.test(name));
  const covers = [...names].filter((name) => /\scover$/i.test(name));
  const join = (a: string[], b: string[]) =>
    [a.join("、"), b.join("　　")].filter(Boolean).join("　　");
  const shorten = (names: string[]) =>
    names
      .slice(0, 3)
      .map(
        (name, index) => name + (index === 2 && names.length > 3 ? "等" : ""),
      );
  const full = join(originals, covers),
    short = join(shorten(originals), shorten(covers));
  return { full, short };
}

export function songCredits(
  song: Song,
  versions: readonly SongVersion[],
  tags: ReadonlyMap<string, Tag>,
) {
  const { full, short } = performerCredits(song, versions, tags);
  const credits = new Set([full, ...full.split(/、|\u3000\u3000/u)]);
  const series = [
    ...new Set(
      song.tagIds.flatMap((id) => {
        const tag = tags.get(id);
        return tag?.scope === "track" &&
          (tag.id.startsWith("metadata-project:") ||
            ["企划", "系列与组合", "シリーズ"].includes(tag.category ?? "")) &&
          !credits.has(tag.name)
          ? [tag.name]
          : [];
      }),
    ),
  ].join(" / ");

  return {
    short: [short, series].filter(Boolean).join(" · "),
    full: [full, series].filter(Boolean).join(" · "),
  };
}
