import type { MetadataCatalog } from "@/modules/metadata/catalog.js";
import { key } from "@/modules/metadata/identity.js";

// Preserve the source ensemble credit; split only the explicit multiplication separator.
// Component names are source tokens, not inferred expansions of nicknames.
export function splitBandoriPerformerCredits(catalog: MetadataCatalog) {
  const result = structuredClone(catalog);
  const byId = new Map(result.performers.map((p) => [p.id, p]));
  const splitId = (id: string) => {
    const actor = byId.get(id);
    if (
      !actor ||
      actor.projectId !== "bang-dream" ||
      typeof actor.name !== "string" ||
      !actor.name.includes("×")
    )
      return [id];
    const tokens = actor.name.split("×").map((name) => name.trim());
    if (tokens.some((t) => !t))
      throw new Error(`Empty performer component in ${actor.name}`);
    return tokens.map((name) => {
      const existing = result.performers.find(
        (p) =>
          p.projectId === actor.projectId &&
          p.name === name &&
          !p.name.includes("×"),
      );
      if (existing) return existing.id;
      const componentId = `bandori:credit:${key(name)}`;
      if (!byId.has(componentId)) {
        const sources = (actor.sources || [actor.source]).map((s) => ({
          ...s,
          id: `${s.id}:component:${key(name)}`,
          sourceId: `${s.sourceId}:component:${key(name)}`,
        }));
        // Unknown person/group classification stays null; it is still a named credit entity.
        const component = {
          id: componentId,
          projectId: actor.projectId,
          name,
          kind: null,
          aliases: null,
          source: sources[0],
          sources,
          sourceEnsembleId: actor.id,
        };
        result.performers.push(component);
        byId.set(componentId, component);
      }
      return componentId;
    });
  };
  for (const version of result.versions) {
    version.performerIds = [
      ...new Set(version.performerIds.flatMap(splitId)),
    ].sort();
    if (version.vocalistIds)
      version.vocalistIds = [
        ...new Set(version.vocalistIds.flatMap(splitId)),
      ].sort();
  }
  return result;
}
