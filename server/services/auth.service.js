"use strict";
// 登录与令牌：本系统自己签发/校验 JWT（密钥单独一份，跟跟单/计件/报销互不影响）。
// token 不过期，跟另外三个系统一致：只有主动退出、账号被停用才需要重新登录。
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { unauthorized, HttpError } = require("../errors");

const ROLE_LABEL = { admin: "管理员", operator: "操作员" };
const MAX_FAILS = 10;
const LOCK_MS = 15 * 60 * 1000;
const MAX_PHONE = 20;

function loadSecret(config) {
  if (config.jwtSecret) return config.jwtSecret;
  const file = path.join(config.dataDir, ".jwt_secret_erp");
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    const s = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  }
}

/** 发给前端的用户信息（不含密码哈希） */
const userPublic = (u) => ({
  id: u.id, name: u.name, phone: u.phone, role: u.role, roleLabel: ROLE_LABEL[u.role] || u.role,
  isAdmin: u.role === "admin", active: u.active,
});

function createAuthService({ repos, config }) {
  const secret = loadSecret(config);
  // 测试里 bcrypt 轮数调低，不然每个测试都要慢几百毫秒
  const rounds = config.env === "test" ? 4 : 10;
  // 查无此人时也跑一次 bcrypt，响应时间跟"密码错"一样，没法靠计时试出哪些手机号是员工
  const dummyHash = bcrypt.hashSync(crypto.randomBytes(12).toString("hex"), rounds);
  // 按手机号记连续输错次数，防有人一直猜密码
  const fails = new Map();

  function checkLock(phone) {
    const f = fails.get(phone);
    if (f && f.count >= MAX_FAILS && Date.now() - f.at < LOCK_MS) {
      throw new HttpError(429, "密码输错次数太多，请 15 分钟后再试");
    }
  }
  function recordFail(phone) {
    if (phone.length > MAX_PHONE) return; // 不会是真账号，记了只占内存
    const now = Date.now();
    for (const [k, f] of fails) if (now - f.at >= LOCK_MS) fails.delete(k); // 过期的清掉，不然谁都能让它一直涨
    const f = fails.get(phone);
    fails.set(phone, { count: f ? f.count + 1 : 1, at: now });
  }

  // 异步比较：同步版在有人狂试密码时会卡住整个服务
  const verifyPassword = (pw, hash) => bcrypt.compare(String(pw || ""), hash || dummyHash);
  // 登录不过期（用户要的）；pv = 密码哈希的尾巴：改密码、重置密码后带 pv 的旧 token 作废。这次之前发的没有 pv，照旧能用
  const pv = (u) => String(u.passwordHash || "").slice(-10);
  const signToken = (user) => jwt.sign({ id: user.id, pv: pv(user) }, secret);

  return {
    userPublic,
    fails,
    /** 改了自己的密码：旧 token 作废了，给一个新的接着用 */
    tokenFor: (id) => signToken(repos.users.byId(id)),
    hashPassword: (pw) => bcrypt.hashSync(String(pw), rounds),
    verifyPassword,

    /** 校验 token，返回在职账号；否则 null */
    userFromToken(token) {
      let payload;
      try { payload = jwt.verify(token, secret); } catch { return null; }
      const u = repos.users.byId(payload.id);
      return u && u.active && (payload.pv === undefined || payload.pv === pv(u)) ? u : null;
    },

    async login(phone, password) {
      const p = String(phone || "").replace(/\s+/g, "");
      checkLock(p);
      const u = p ? repos.users.byPhone(p) : null;
      const ok = await verifyPassword(password, u && u.passwordHash);
      if (!u || !ok) {
        recordFail(p);
        throw unauthorized("手机号或密码不对");
      }
      if (!u.active) throw unauthorized("账号已停用，请联系管理员");
      fails.delete(p);
      return { token: signToken(u), user: userPublic(u) };
    },
  };
}

module.exports = { createAuthService, userPublic, ROLE_LABEL };
