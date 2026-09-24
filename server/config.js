"use strict";
// 读环境变量，给出整个服务的配置。测试时直接传 overrides，不用改 process.env。
const path = require("path");

/** SEED_USERS="张三:admin,李四:operator" → [{ name, role }] */
function parseSeedUsers(text) {
  return String(text || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const [name, role] = pair.split(":").map((s) => (s || "").trim());
      return { name, role: role === "admin" ? "admin" : "operator" };
    })
    .filter((u) => u.name);
}

function loadConfig(overrides = {}) {
  const env = process.env;
  return {
    env: env.NODE_ENV || "development",
    port: Number(env.PORT) || 3003,
    dataDir: env.DATA_DIR || path.resolve(__dirname, "..", "data"),
    gendanDb: env.GENDAN_DB || "",
    seedUsers: parseSeedUsers(env.SEED_USERS),
    jwtSecret: env.JWT_SECRET || "",
    vapidSubject: env.VAPID_SUBJECT || "mailto:admin@glorytianjin.com",
    ...overrides,
  };
}

module.exports = { loadConfig, parseSeedUsers };
