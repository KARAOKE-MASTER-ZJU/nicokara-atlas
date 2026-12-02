import {changePassword, isAdmin, loginAdmin, loginUser, logoutUser, registerUser, userSession} from '../../domains/accounts/service.js';
import type {Routes} from '../context.js';
import {badRequest, json} from '../response.js';
import {sessionCookie, sessionResponse} from '../session.js';

function username(value: unknown) {
  if (typeof value !== 'string') throw badRequest('用户名格式不正确');
  const name = value.trim();
  if ([...name].length < 2 || [...name].length > 24 || /[\u0000-\u001f\u007f]/.test(name))
    throw badRequest('用户名长度应为 2 到 24 个字符');
  return name;
}

export const accountRoutes: Routes = {
  '/api/users/register': async ({pool, request, body}) => {
    if (request.method === 'POST') {
      const input = await body(request);
      return sessionResponse(await registerUser(pool, username(input.username), input.password), 201);
    }
  },
  '/api/users/login': async ({pool, request, body}) => {
    if (request.method === 'POST') {
      const input = await body(request);
      return sessionResponse(await loginUser(pool, username(input.username), input.password));
    }
  },
  '/api/users/session': async ({pool, token, request}) => {
    if (request.method === 'GET') {
      const user = await userSession(pool, token, false);
      return json({username:user.username, must_change_password:user.must_change_password});
    }
  },
  '/api/users/password': async ({pool, token, request, body}) => {
    if (request.method === 'POST') {
      const input = await body(request);
      return sessionResponse(await changePassword(pool, token, input.oldPassword, input.newPassword));
    }
  },
  '/api/users/logout': async ({pool, token, request}) => {
    if (request.method === 'POST') {
      await logoutUser(pool, token);
      return json({success:true}, 200, {'Set-Cookie':sessionCookie('')});
    }
  },
  '/api/admin/login': async ({pool, request, body}) => {
    if (request.method === 'POST') {
      const input = await body(request);
      return json(await loginAdmin(pool, input.email, input.password));
    }
  },
  '/api/admin/session': async ({pool, token, request}) => {
    if (request.method === 'GET') return json({admin:await isAdmin(pool, token)});
  }
};
