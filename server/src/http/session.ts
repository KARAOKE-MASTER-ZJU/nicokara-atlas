import type {UserSessionResponse} from '../domains/accounts/model.js';
import {json} from './response.js';

const cookieName = '__Host-atlas_session=';
export function readToken(request: Request) {
  const cookieToken = request.headers.get('Cookie')?.split(';').map(part=>part.trim()).find(part=>part.startsWith(cookieName))?.slice(cookieName.length) || '';
  return request.headers.get('Authorization')?.replace(/^Bearer /,'') || cookieToken;
}

export const sessionCookie = (value: string) => cookieName + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + (value ? 2592000 : 0);

export function sessionResponse(session: UserSessionResponse, status=200) {
  return json(session,status,{'Set-Cookie':sessionCookie(session.access_token)});
}
