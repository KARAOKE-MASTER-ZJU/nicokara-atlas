export type TagCategory = 'language' | 'performer' | 'song_version_type' | 'video_version' | 'vocal' | 'video_length' | 'other';
export type TagScope = 'track' | 'songVersion' | 'video';
export type TagStatus = 'active' | 'pending';

export interface Tag { id: string; name: string; category: TagCategory; aliases: string[]; scope: TagScope; status: TagStatus }
export interface Track { id: string; additionalIds?: string[]; title: string; aliases: string[]; note: string; tagIds: string[] }
export interface SongVersion { id: string; trackId: string; displayName: string; tagIds: string[]; note: string }
export interface Video { id: string; songVersionId: string; title: string; url: string; platform: string; duration?: string; uploader?: string; uploaderId?: string | null; tagIds: string[]; note: string; priority: number; available: boolean }
export interface Library { tags: Tag[]; tracks: Track[]; versions: SongVersion[]; videos: Video[] }
export interface VersionMatch { version: SongVersion; videos: Video[] }
export interface TrackMatch { track: Track; versions: VersionMatch[] }
