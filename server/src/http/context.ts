import type {Pool} from 'pg';
import type {Actor} from '../domains/accounts/model.js';
import type {createRateLimit} from './rate-limit.js';
import type {readJson} from './response.js';

export interface RouteContext {
  pool: Pool;
  readOnly: boolean;
  request: Request;
  url: URL;
  route: string;
  token: string;
  account: () => Promise<Actor>;
  body: typeof readJson;
  rateLimit: ReturnType<typeof createRateLimit>;
}

export type Route = (ctx: RouteContext) => Promise<Response | undefined>;
export type Routes = Record<string, Route>;
