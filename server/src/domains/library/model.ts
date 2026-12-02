import {validateLibrary as validateSnapshot} from '@atlas/shared/rules/backup-data.mjs';
import type {SongVersion, Tag, Track} from '../../types.js';

export type LibraryTag = Tag & {
  scope: NonNullable<Tag['scope']>;
  userEdited?: unknown;
  sidebarGroup?: unknown;
  uploaderId?: string;
};

export interface LibraryVideo {
  id: string;
  songVersionId: string;
  title: string;
  url: string;
  tagIds: string[];
  available?: boolean;
  reviewEligible?: boolean;
  note?: string;
  uploader?: string;
  uploaderId?: string | number | null;
}

export interface LibraryData {
  tags: LibraryTag[];
  tracks: (Track & {title: string; aliases: string[]; tagIds: string[]})[];
  versions: (SongVersion & {tagIds: string[]})[];
  videos: LibraryVideo[];
}

export interface LibraryRow {
  data: LibraryData;
  version: string;
}

// The shared validator returns a JSON clone. The mutable server view includes
// optional metadata used by the existing tag derivation rules.
export const validateLibrary = validateSnapshot as (input: unknown) => LibraryData;
