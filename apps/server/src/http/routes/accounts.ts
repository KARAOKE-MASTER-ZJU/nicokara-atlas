import type { FastifyPluginAsync } from "fastify";
import {
  changePassword,
  isAdmin,
  loginAdmin,
  loginUser,
  logoutUser,
  registerUser,
  userSession,
} from "@/modules/accounts/service.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";
import { badRequest } from "@/http/response.js";
import { readToken, sendSession, sessionCookie } from "@/http/session.js";

function username(value: unknown) {
  if (typeof value !== "string") throw badRequest("用户名格式不正确");
  const name = value.trim();
  if (
    [...name].length < 2 ||
    [...name].length > 24 ||
    /[\u0000-\u001f\u007f]/.test(name)
  )
    throw badRequest("用户名长度应为 2 到 24 个字符");
  return name;
}

export const accountRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.post<JsonRoute>("/api/users/register", async ({ body }, reply) =>
    sendSession(
      reply,
      await registerUser(pool, username(body.username), body.password),
      201,
    ),
  );
  app.post<JsonRoute>("/api/users/login", async ({ body }, reply) =>
    sendSession(
      reply,
      await loginUser(pool, username(body.username), body.password),
    ),
  );
  app.get("/api/users/session", async ({ headers }) => {
    const user = await userSession(pool, readToken(headers), false);
    return {
      username: user.username,
      must_change_password: user.must_change_password,
    };
  });
  app.post<JsonRoute>("/api/users/password", async ({ headers, body }, reply) =>
    sendSession(
      reply,
      await changePassword(
        pool,
        readToken(headers),
        body.oldPassword,
        body.newPassword,
      ),
    ),
  );
  app.post("/api/users/logout", async ({ headers }, reply) => {
    await logoutUser(pool, readToken(headers));
    return reply
      .header("Set-Cookie", sessionCookie(""))
      .send({ success: true });
  });
  app.post<JsonRoute>("/api/admin/login", async ({ body }) =>
    loginAdmin(pool, body.email, body.password),
  );
  app.get("/api/admin/session", async ({ headers }) => ({
    admin: await isAdmin(pool, readToken(headers)),
  }));
};
