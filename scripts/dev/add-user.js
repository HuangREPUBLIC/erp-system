"use strict";
// 开发用：往本地库里加一个账号（本地没有跟单系统的密码可搬时用）。
// 用法：node scripts/dev/add-user.js <姓名> <手机号> <密码> [admin|operator]
const path = require("path");
const { loadConfig } = require("../../server/config");
const { openDb } = require("../../server/db/connection");
const { migrate } = require("../../server/db/schema");
const { createRepositories } = require("../../server/repositories");
const { createAuthService } = require("../../server/services/auth.service");
const { createUsersService } = require("../../server/services/users.service");

const [name, phone, password, role = "admin"] = process.argv.slice(2);
if (!name || !phone || !password) {
  console.log("用法：node scripts/dev/add-user.js <姓名> <手机号> <密码> [admin|operator]");
  process.exit(1);
}
const config = loadConfig();
require("fs").mkdirSync(config.dataDir, { recursive: true });
const db = openDb(path.join(config.dataDir, "erp.db"));
migrate(db);
const repos = createRepositories(db);
const users = createUsersService({ repos, auth: createAuthService({ repos, config }) });
console.log("已添加", users.create({ name, phone, password, role }));
db.close();
