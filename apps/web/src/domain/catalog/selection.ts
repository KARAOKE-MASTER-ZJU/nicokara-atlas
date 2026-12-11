export type CatalogPick = Readonly<{ kind: "track" | "video"; id: string }>;

export function pickKey(pick: CatalogPick) {
  return pick.kind + ":" + pick.id;
}
