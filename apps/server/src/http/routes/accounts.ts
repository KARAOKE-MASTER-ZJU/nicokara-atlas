import type { FastifyPluginAsync } from "fastify";
import {
  changePassword,
  changeUser,
  listUsers,
  isAdmin,
  loginAdmin,
  loginUser,
  logoutUser,
  registerUser,
  userSession,
} from "@/modules/accounts/service.js";
import { account } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";
import { badRequest } from "@/http/response.js";
import { readToken, sendSession, sessionCookie } from "@/http/session.js";

/**
 * 校验并规范化用户名（去首尾空白、限制 2~24 个 Unicode 字符且禁止控制字符）
 * @param value 请求体中的原始用户名字段
 * @returns 校验通过后的用户名
 */
function username(value: unknown) {
  if (typeof value !== "string") throw badRequest("用户名格式不正确");
  const name = value.trim();
  // 使用展开符按 Unicode 码点计数，避免中文或 emoji 长度统计偏差
  if (
    [...name].length < 2 ||
    [...name].length > 24 ||
    /[\u0000-\u001f\u007f]/.test(name)
  )
    throw badRequest("用户名长度应为 2 到 24 个字符");
  return name;
}

/**
 * 注册普通用户与管理员的账号、会话及密码管理路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池）
 */
export const accountRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // 用户注册并下发会话 Cookie
  app.post<JsonRoute>("/api/users/register", async ({ body }, reply) =>
    sendSession(
      reply,
      await registerUser(pool, username(body.username), body.password),
      201,
    ),
  );
  // 用户登录并下发会话 Cookie
  app.post<JsonRoute>("/api/users/login", async ({ body }, reply) =>
    sendSession(
      reply,
      await loginUser(pool, username(body.username), body.password),
    ),
  );
  // 查询当前用户登录态（允许尚未修改初始密码的会话读取）
  app.get("/api/users/session", async ({ headers }) => {
    const user = await userSession(pool, readToken(headers), false);
    return {
      username: user.username,
      must_change_password: user.must_change_password,
      role: user.role ?? "user",
    };
  });
  // 修改当前用户密码并刷新会话 Cookie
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
  // 退出登录并清除会话 Cookie
  app.post("/api/users/logout", async ({ headers }, reply) => {
    await logoutUser(pool, readToken(headers));
    return reply
      .header("Set-Cookie", sessionCookie(""))
      .send({ success: true });
  });
  // 管理员登录（返回管理端凭证，不写入普通用户会话 Cookie）
  app.post<JsonRoute>("/api/admin/login", async ({ body }) =>
    loginAdmin(pool, body.email, body.password),
  );
  // 检查当前请求令牌是否具备管理员权限
  app.get("/api/admin/session", async ({ headers }) => ({
    admin: await isAdmin(pool, readToken(headers)),
  }));
  // 用户管理页：?q=&filter=all|trusted|user|admin|disabled&sort=changes|excluded|oldest|newest&page=
  app.get<{ Querystring: Record<string, unknown> }>(
    "/api/admin/users",
    async (request) =>
      listUsers(pool, request.query ?? {}, await account(pool, request)),
  );
  // 管理员停用 / 恢复普通账号、设为受信任 / 取消：{ disabled?, role? }
  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/api/admin/users/:id",
    async (request) =>
      changeUser(
        pool,
        request.params.id,
        request.body,
        await account(pool, request),
      ),
  );
};
