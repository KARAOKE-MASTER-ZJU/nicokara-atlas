import type {Pool} from 'pg';

export function initializeRuntime(pool: Pool): Promise<void>;
