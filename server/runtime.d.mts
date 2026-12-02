import type {Pool} from 'pg';

export function initializeRuntime(pool: Pool): Promise<void>;
export function fetchBilibili(request: Request, options: {waitUntil(promise: Promise<unknown>): void}): Promise<Response | null>;
