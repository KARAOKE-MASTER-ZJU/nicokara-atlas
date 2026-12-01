import type {IncomingMessage, ServerResponse} from 'node:http'

export function localRoutes(options: {upstream: string; serving: 'dev' | 'build'}): (request: IncomingMessage) => Promise<Response | undefined>
export function sendLocalResponse(response: Response, outgoing: ServerResponse, head?: boolean): Promise<void>
export function localRouteError(error: unknown): Response
