import type { Resource } from "./model.ts";

export function resourceUnavailable(resource: Resource) {
  return (
    resource.available === false ||
    resource.resourceCheck?.status === "unavailable" ||
    resource.tagIds.includes("resource-unavailable")
  );
}

export function resourcePriority(resource: Resource, now: number) {
  const metadata = resource.weightMetadata;
  if (metadata?.version !== "favorites-time365-collection5-v1") return 0;
  const published = Number(metadata.publishedDate),
    favorites = Number(metadata.favorites);
  if (
    !Number.isFinite(published) ||
    published <= 0 ||
    !Number.isFinite(favorites)
  )
    return 0;
  const ageDays = Math.max(0, (now / 1000 - published) / 86400);
  const songs = Math.max(1, Number(metadata.songCount) || 1);
  return (
    Math.round(
      Math.max(0, favorites) *
        (0.5 + 0.5 * 2 ** (-ageDays / 365)) *
        (1 + Math.max(songs - 4, 0) / 4) ** -0.75 *
        100,
    ) / 100
  );
}

export function sortedResources(
  resources: readonly Resource[],
  now: number,
): Resource[] {
  const unique = new Map<string, Resource>();
  for (const resource of resources)
    if (!unique.has(resource.id)) unique.set(resource.id, resource);
  return [...unique.values()]
    .map((resource) => ({
      resource,
      priority: resourcePriority(resource, now),
    }))
    .sort((a, b) => b.priority - a.priority)
    .map((entry) => entry.resource);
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
