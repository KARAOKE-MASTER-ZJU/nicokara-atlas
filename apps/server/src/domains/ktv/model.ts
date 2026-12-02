export interface PlatformSong {
  id: string;
  title: string;
  url: string;
  addedBy: string;
}
export interface RoomList {
  uuid: string;
  queued: PlatformSong[];
  sung: PlatformSong[];
  singing?: PlatformSong | null;
}
export interface AddInput {
  roomId: string;
  uuid: string;
  requestId: string;
  song: PlatformSong;
  ownerToken?: string;
  allowUnverified?: boolean;
  skipResourceCheck?: boolean;
}
export interface KtvFailure extends Error {
  code?: string;
}
export interface ResourceConfirmation {
  index: number;
  code: string;
  message: string;
}
export interface BatchResult {
  index: number;
  songId: string;
  success: boolean;
  message?: string;
  code?: string | null;
}
export interface BatchRow {
  id: string;
  items: AddInput[];
  status: "queued" | "running" | "completed" | "awaiting_confirmation";
  completed: number;
  succeeded: number;
  failed: number;
  attempts: number;
  results: BatchResult[];
  item_attempts: Record<number, number>;
  resource_error: ResourceConfirmation | null;
}
