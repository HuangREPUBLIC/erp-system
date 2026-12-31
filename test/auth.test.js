"use strict";
// 登录、当前用户、改密码，以及首次启动从跟单系统搬账号。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bcrypt = require("bcryptjs");
const { DatabaseSync } = require("node:sqlite");
const { startApp, ADMIN, OPERATOR } = require("./helpers/app");

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.stop(); });

test("手机号密码对就能登录，返回 token 和用户信息", async () => {
  const r = await t.api("POST", "/api/login", ADMIN);
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.equal(r.body.user.role, "admin");
  assert.equal(r.body.user.passwordHash, undefined, "不能把密码哈希发给前端");
});

test("密码错、手机号不存在都返回同样的 401", async () => {
  const wrong = await t.api("POST", "/api/login", { phone: ADMIN.phone, password: "nope" });
  const nobody = await t.api("POST", "/api/login", { phone: "13900000000", password: "nope" });
  assert.equal(wrong.status, 401);
  assert.equal(nobody.status, 401);
  assert.equal(wrong.body.error, nobody.body.error);
});

test("没带 token 访问接口 401；带了能拿到自己", async () => {
  assert.equal((await t.api("GET", "/api/me")).status, 401);
  const token = await t.login(OPERATOR);
  const me = await t.api("GET", "/api/me", undefined, token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.phone, OPERATOR.phone);
});

test("改密码要验旧密码，改完新密码能登录", async () => {
  const token = await t.login(OPERATOR);
  const bad = await t.api("POST", "/api/password", { oldPassword: "xxx", newPassword: "newpass1" }, token);
  assert.equal(bad.status, 400);
  const ok = await t.api("POST", "/api/password", { oldPassword: OPERATOR.password, newPassword: "newpass1" }, token);
  assert.equal(ok.status, 200);
  assert.equal((await t.api("POST", "/api/login", { phone: OPERATOR.phone, password: "newpass1" })).status, 200);
  // 改回去，别影响其他测试
  await t.api("POST", "/api/password", { oldPassword: "newpass1", newPassword: OPERATOR.password }, token);
});

test("同一个手机号连续输错太多次会被暂时锁住", async () => {
  const phone = "13911112222";
  let last;
  for (let i = 0; i < 11; i++) last = await t.api("POST", "/api/login", { phone, password: "x" });
  assert.equal(last.status, 429);
});

test("输错记录不会一直涨：太长的不记，过期的清掉", async () => {
  const { fails } = t.services.auth;
  await t.api("POST", "/api/login", { phone: "9".repeat(5000), password: "x" });
  assert.ok([...fails.keys()].every((k) => k.length <= 20));
  fails.set("13911113333", { count: 10, at: Date.now() - 16 * 60 * 1000 });
  await t.api("POST", "/api/login", { phone: "13911114444", password: "x" });
  assert.equal(fails.has("13911113333"), false);
  assert.equal(fails.get("13911114444").count, 1);
});

test("首次启动按姓名从跟单系统的库搬账号，密码哈希原样照抄", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-gendan-"));
  const gendanDb = path.join(dir, "daka.db");
  const src = new DatabaseSync(gendanDb);
  src.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL,
    password_hash TEXT NOT NULL, role TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`);
  const hash = bcrypt.hashSync("oldpass", 4);
  const insert = src.prepare("INSERT INTO users VALUES (?,?,?,?,?,?,?)");
  insert.run("a", "甲", "13700000001", hash, "admin", 0, 1);
  insert.run("b", "乙", "13700000002", hash, "sales", 0, 1);
  insert.run("c", "丙", "13700000003", hash, "sales", 1, 1); // 跟单里已删除的不搬
  src.close();

  const app2 = await startApp({
    env: "production", gendanDb,
    seedUsers: [{ name: "甲", role: "admin" }, { name: "乙", role: "operator" }, { name: "丙", role: "operator" }, { name: "查无此人", role: "operator" }],
  });
  try {
    const r = await app2.api("POST", "/api/login", { phone: "13700000002", password: "oldpass" });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, "operator");
    const admin = await app2.login({ phone: "13700000001", password: "oldpass" });
    const list = await app2.api("GET", "/api/users", undefined, admin);
    assert.deepEqual(list.body.users.map((u) => u.name).sort(), ["乙", "甲"]);
  } finally {
    await app2.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
