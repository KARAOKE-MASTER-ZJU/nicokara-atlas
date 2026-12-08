import type { Resource } from "./model.ts";

export function resourceUnavailable(resource: Resource) {
  return !resource.available;
}

/**
 * 同一首歌内的资源顺序：已审核在前，再按权重从高到低
 * 未审核的资源照常显示，只是排在后面
 */
export function sortedResources(resources: readonly Resource[]): Resource[] {
  const unique = new Map<string, Resource>();
  for (const resource of resources)
    if (!unique.has(resource.id)) unique.set(resource.id, resource);
  return [...unique.values()].sort(
    (a, b) =>
      Number(a.status !== "reviewed") - Number(b.status !== "reviewed") ||
      b.priority - a.priority,
  );
}

export function preferredResource(
  usable: readonly Resource[],
  preferredId?: string,
) {
  return (
    usable.find((resource) => resource.id === preferredId) ??
    usable.find((resource) => resource.tagIds.includes("on")) ??
    usable[0]
  );
}

export function safeResourceUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

export function videoShareText(title: string, value: string) {
  let url = value;
  try {
    const parsed = new URL(value);
    if (/(^|\.)bilibili\.com$/i.test(parsed.hostname)) {
      parsed.searchParams.delete("share_source");
      parsed.searchParams.delete("vd_source");
      parsed.searchParams.append("share_source", "copy_web");
      parsed.searchParams.append(
        "vd_source",
        "f24ffc9e4564ac2b880b273e635c6610",
      );
      url = parsed.toString();
    }
  } catch {
    // Keep the original value when it is not a URL.
  }
  return "【" + title + "】 " + url;
}
