"use strict";
// 首次启动（账号表为空）时建账号：
//  - 测试环境：种两个测试账号；
//  - 其余：按 SEED_USERS 里的姓名去跟单系统的库查手机号和密码哈希，原样搬过来（大家用原来的密码登录）。
// 搬完之后本系统自己管账号，不再碰跟单系统的库。
const fs = require("fs");
const { DatabaseSync } = require("node:sqlite");
const { uid } = require("../utils/ids");
const { ROLE_LABEL } = require("../services/auth.service");

const TEST_USERS = [
  { name: "测试管理员", phone: "13800000001", role: "admin" },
  { name: "测试操作员", phone: "13800000002", role: "operator" },
];

function seedUsers({ repos, config, auth }) {
  if (repos.users.count() > 0) return;

  if (config.env === "test") {
    const hash = auth.hashPassword("test1234");
    for (const u of TEST_USERS) repos.users.insert({ id: uid(), ...u, passwordHash: hash });
    return;
  }

  if (!config.seedUsers.length) {
    console.warn("[seed] 账号表是空的，也没配 SEED_USERS，暂时没人能登录");
    return;
  }
  if (!config.gendanDb || !fs.existsSync(config.gendanDb)) {
    console.warn(`[seed] 找不到跟单系统的库：${config.gendanDb || "（没配 GENDAN_DB）"}，账号没搬`);
    return;
  }

  const src = new DatabaseSync(config.gendanDb, { readOnly: true });
  try {
    const find = src.prepare(
      "SELECT phone, password_hash FROM users WHERE name = ? AND deleted = 0 ORDER BY created_at DESC LIMIT 1"
    );
    for (const { name, role } of config.seedUsers) {
      const row = find.get(name);
      if (!row) {
        console.warn(`[seed] 跟单系统里没有在职的「${name}」，跳过，请管理员在员工管理里补`);
        continue;
      }
      if (repos.users.byPhone(row.phone)) continue;
      repos.users.insert({ id: uid(), name, phone: row.phone, role, passwordHash: row.password_hash });
      console.log(`[seed] 已从跟单系统搬来账号：${name}（${ROLE_LABEL[role]}）`);
    }
  } finally {
    src.close();
  }
}

module.exports = { seedUsers };
