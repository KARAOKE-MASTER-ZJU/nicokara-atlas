import type { MetadataCatalog } from "@/modules/metadata/catalog.js";
import { key } from "@/modules/metadata/identity.js";

/**
 * 按显式连接符「×」拆分邦邦复合演唱署名（保留原组合实体并在拆分项上记录 sourceEnsembleId，不擅自展开昵称）
 * @param catalog 待处理的元数据目录
 * @returns 拆分复合署名后的目录副本
 */
export function splitBandoriPerformerCredits(catalog: MetadataCatalog) {
  const result = structuredClone(catalog);
  const byId = new Map(result.performers.map((p) => [p.id, p]));
  // 对含「×」的 bang-dream 演唱者逐段拆分为已有实体或新建独立署名实体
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
        // 无法判断个人或组合时保持 kind 为 null，但仍作为具名署名实体入库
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
  // 回写所有版本的 performerIds 与 vocalistIds（去重并排序）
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
