import type {MetadataReview} from '../../server/src/domains/metadata/catalog.js';

export function key(...parts: unknown[]): string;
export function review(catalog: {reviews: MetadataReview[]}, reason: string, evidence: Record<string, unknown>): void;
