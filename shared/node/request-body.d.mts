import type {IncomingMessage} from 'node:http';
import type {PassThrough, Readable} from 'node:stream';

export const requestLimits: Readonly<{wire: number; decoded: number}>;
export function decodePayload(incoming: Readable, encoding?: string | string[]): PassThrough & {readonly receivedEncodedLength: number};
export function bodyError<T>(cause: T): T | (Error & {status: number; code?: string});
export function readRequestBody(incoming: IncomingMessage): Promise<Buffer>;
