import type {Pool} from 'pg';
import type {Route} from '../src/http/context.js';

export interface KtvClient {
  readRoom(roomId: string | null, uuid: string | null): Promise<{roomId: string; uuid: string; queuedCount: number}>;
  add(input: unknown): Promise<unknown>;
}

export const legacyPaths: ReadonlySet<string>;
export function createLegacyRoutes(pool: Pool, ktv?: KtvClient): Route;
