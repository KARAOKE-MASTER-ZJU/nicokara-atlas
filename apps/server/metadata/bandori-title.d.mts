import type {MetadataCatalog} from '../src/domains/metadata/catalog.js';

export function excludeTaggedBandoriTracks<T extends MetadataCatalog>(catalog: T): {
  catalog: T;
  excluded: {trackId: string; original: string; labels: string[]; versionIds: string[]}[];
};
