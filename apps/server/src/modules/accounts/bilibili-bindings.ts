import { randomInt } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { readUserCard } from "@atlas/bilibili";
import { transaction, type DatabaseQuery } from "@/infra/db/database.js";
import { currentBilibiliBinding } from "./repository.js";
import { normalizeBilibiliMid } from "./model.js";

export type UserCardReader = (
  mid: string,
  signal?: AbortSignal,
) => ReturnType<typeof readUserCard>;

const fail = (status: number, code: string, message: string) =>
  Object.assign(new Error(message), { status, code });
const taken = () =>
  fail(
    409,
    "BILIBILI_TAKEN",
    "这个 B 站账号已绑定其他站内账号，请换一个 UID 或先在原账号解绑。",
  );
const noChallenge = () =>
  fail(400, "BILIBILI_NO_CHALLENGE", "验证码已失效，请重新获取。");

/** 配置写错时在启动阶段报错，避免意外放开等级门槛。 */
export function configuredBilibiliMinLevel() {
  const value = process.env.BILIBILI_MIN_LEVEL ?? "3";
  const level = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(level))
    throw new Error("BILIBILI_MIN_LEVEL 必须是非负整数");
  return level;
}

/** 同一账号的领码、换绑、解绑按取得行锁的先后生效。读外部签名不持锁。 */
async function lockProfile(client: PoolClient, profileId: string) {
  const result = await client.query(
    "SELECT id FROM profiles WHERE id=$1 AND NOT disabled FOR UPDATE",
    [profileId],
  );
  if (!result.rows.length) throw fail(403, "ACCOUNT_DISABLED", "账号已停用。");
}

async function checkAvailable(
  db: DatabaseQuery,
  profileId: string,
  mid: string,
) {
  const {
    rows: [state],
  } = await db.query<{ blocked: boolean; taken: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM bilibili_bindings b JOIN profiles p ON p.id=b.profile_id
        WHERE b.mid=$1 AND p.disabled
     ) AS blocked, EXISTS (
       SELECT 1 FROM bilibili_bindings WHERE mid=$1 AND profile_id<>$2 AND unbound_at IS NULL
     ) AS taken`,
    [mid, profileId],
  );
  if (state.blocked)
    throw fail(403, "BILIBILI_BLOCKED", "该 B 站账号已被限制绑定");
  if (state.taken) throw taken();
}

function endBinding(client: PoolClient, profileId: string) {
  return client.query(
    "UPDATE bilibili_bindings SET unbound_at=statement_timestamp() WHERE profile_id=$1 AND unbound_at IS NULL",
    [profileId],
  );
}

interface Challenge {
  mid: string;
  code: string;
  expiresAt: number;
}

/** 验证码仅在本服务进程中有效。绑定成功后只保存 UID 和当时的昵称。 */
export function createBilibiliBindings(
  pool: Pool,
  readCard: UserCardReader,
  minLevel: number,
) {
  const pending = new Map<string, Challenge>();

  function currentChallenge(profileId: string) {
    const challenge = pending.get(profileId);
    if (!challenge || challenge.expiresAt <= Date.now()) {
      pending.delete(profileId);
      throw noChallenge();
    }
    return challenge;
  }

  return {
    async challenge(profileId: string, input: unknown) {
      const mid = normalizeBilibiliMid(input);
      if (!mid)
        throw fail(
          400,
          "BILIBILI_INVALID_UID",
          "请输入正确的 B 站 UID（纯数字）。",
        );
      return transaction(pool, async (client) => {
        await lockProfile(client, profileId);
        await checkAvailable(client, profileId, mid);
        const now = Date.now();
        // 按发码顺序清掉过期项。重新领码的账号移到队尾。
        for (const [id, challenge] of pending) {
          if (challenge.expiresAt > now) break;
          pending.delete(id);
        }
        const code =
          "nk-" +
          randomInt(36 ** 6)
            .toString(36)
            .padStart(6, "0");
        const expiresAt = now + 15 * 60_000;
        pending.delete(profileId);
        pending.set(profileId, { mid, code, expiresAt });
        return { code, expiresAt: new Date(expiresAt).toISOString() };
      });
    },

    async verify(profileId: string, signal?: AbortSignal) {
      const challenge = currentChallenge(profileId);
      const { mid, code } = challenge;
      await checkAvailable(pool, profileId, mid);
      const card = await readCard(mid, signal).catch(() => {
        signal?.throwIfAborted();
        throw fail(
          502,
          "BILIBILI_UNAVAILABLE",
          "暂时无法读取 B 站资料，请稍后再试。",
        );
      });
      return transaction(pool, async (client) => {
        await lockProfile(client, profileId);
        // 验证之间可以并行。与停用事务互斥，避免查完限制后又写入已封的 UID。
        await client.query(
          "LOCK TABLE bilibili_bindings IN ROW EXCLUSIVE MODE",
        );
        // 等待 B 站期间，用户可能重新领码、解绑，或验证码已经到期。
        if (currentChallenge(profileId) !== challenge) throw noChallenge();
        await checkAvailable(client, profileId, mid);
        if (!card)
          throw fail(
            404,
            "BILIBILI_UID_NOT_FOUND",
            "未找到这个 B 站 UID，请检查是否填错。",
          );
        if (!card.sign.includes(code))
          throw fail(
            400,
            "BILIBILI_CODE_MISSING",
            "签名里还没看到验证码，确认已保存后稍等片刻再试。",
          );
        if (card.level < minLevel)
          throw fail(
            403,
            "BILIBILI_LEVEL",
            `B 站等级需达到 Lv.${minLevel} 才能绑定。`,
          );

        const current = await currentBilibiliBinding(client, profileId);
        if (current?.mid !== mid) {
          if (current) await endBinding(client, profileId);
          // 两人同时验证时，唯一索引决定归属。没抢到就回滚，原绑定继续生效。
          const inserted = await client.query(
            `INSERT INTO bilibili_bindings(profile_id,mid,name) VALUES($1,$2,$3)
             ON CONFLICT (mid) WHERE unbound_at IS NULL DO NOTHING RETURNING mid`,
            [profileId, mid, card.name],
          );
          if (!inserted.rows.length) throw taken();
        }
        pending.delete(profileId);
        return {
          bilibili_mid: mid,
          bilibili_name: current?.mid === mid ? current.name : card.name,
        };
      });
    },

    async unbind(profileId: string) {
      return transaction(pool, async (client) => {
        await lockProfile(client, profileId);
        await endBinding(client, profileId);
        pending.delete(profileId);
        return { bilibili_mid: null, bilibili_name: null };
      });
    },
  };
}
