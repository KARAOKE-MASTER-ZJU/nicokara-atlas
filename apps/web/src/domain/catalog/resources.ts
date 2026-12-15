import type { Resource } from "./model.ts";

export function resourceUnavailable(resource: Resource) {
  return !resource.available;
}

/** 分 P 标题与视频总标题不同时返回修剪后的分 P 标题，否则返回空字符串 */
export function distinctPartTitle(
  resource: Pick<Resource, "title" | "partTitle">,
) {
  const part = resource.partTitle.trim();
  const title = resource.title.trim();
  return part && part !== title ? part : "";
}

/** 资源行、复制分享与点歌共用的显示名：有独立分 P 标题时写「分 P 标题 · 总标题」 */
export function resourceDisplayTitle(
  resource: Pick<Resource, "title" | "partTitle">,
) {
  const part = distinctPartTitle(resource);
  const title = resource.title.trim();
  if (!part) return title;
  return title ? part + " · " + title : part;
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
    usable.find((resource) => resource.vocal === "on") ??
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
