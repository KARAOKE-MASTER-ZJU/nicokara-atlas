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

export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ktvFailure = (message: string, status = 400, code?: string) =>
  Object.assign(new Error(message), { status, code });
