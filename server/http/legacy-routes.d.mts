import type {Pool} from 'pg';
import type {Route} from '../src/http/context.js';

export const legacyPaths: ReadonlySet<string>;
export function createLegacyRoutes(pool: Pool): Route;
