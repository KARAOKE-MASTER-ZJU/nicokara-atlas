import { resourceUnavailable } from "@/modules/library/availability.js";
import type { LibraryVideo } from "@/modules/library/model.js";
import { canonicalVocalUrl, vocalEligible } from "./classification.js";
import type { VocalItem, VocalJob } from "./model.js";

export function pendingVocalItems(
  videos: LibraryVideo[],
  selected: ReadonlySet<string>,
  active: VocalJob[],
  relabel: boolean,
) {
  // Completed items may be submitted again. Only the unprocessed suffix occupies the queue.
  const occupied = new Set(
    active.flatMap((job) =>
      job.items.slice(job.completed || 0).map((item) => item.videoId),
    ),
  );
  const items: VocalItem[] = [];
  for (const video of videos) {
    if (!selected.has(video.id) || occupied.has(video.id)) continue;
    if (relabel ? resourceUnavailable(video) : !vocalEligible(video)) continue;
    if (!canonicalVocalUrl(video.url)) continue;
    const item: VocalItem = {
      videoId: video.id,
      title: video.title,
      url: video.url,
    };
    // A manual edit after submission takes precedence over the model's prediction.
    if (relabel) {
      item.relabel = true;
      item.expectedTags = [...(video.tagIds || [])].sort();
    }
    items.push(item);
  }
  return items;
}
