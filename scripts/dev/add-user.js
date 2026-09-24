"use strict";
// 开发用：往本地库里加一个账号（本地没有跟单系统的密码可搬时用）。
// 用法：node scripts/dev/add-user.js <姓名> <手机号> <密码> [admin|operator]
const { loadConfig } = require("../../server/config");
const { createApp } = require("../../server/app");

const [name, phone, password, role = "admin"] = process.argv.slice(2);
if (!name || !phone || !password) {
  console.log("用法：node scripts/dev/add-user.js <姓名> <手机号> <密码> [admin|operator]");
  process.exit(1);
}
const erp = createApp(loadConfig());
console.log("已添加", erp.services.users.create({ name, phone, password, role }));
erp.close();
