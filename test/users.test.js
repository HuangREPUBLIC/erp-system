"use strict";
// 员工管理：只有管理员能加人、改资料、重置密码、停用。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, ADMIN, OPERATOR } = require("./helpers/app");

let t, admin, op;
before(async () => {
  t = await startApp();
  admin = await t.login(ADMIN);
  op = await t.login(OPERATOR);
});
after(async () => { await t.stop(); });

test("操作员不能进员工管理", async () => {
  assert.equal((await t.api("GET", "/api/users", undefined, op)).status, 403);
  assert.equal((await t.api("POST", "/api/users", { name: "x", phone: "13600000000", password: "123456", role: "operator" }, op)).status, 403);
});

test("管理员加人后，新账号立刻能登录", async () => {
  const r = await t.api("POST", "/api/users", { name: "新同事", phone: "13600000001", password: "abc123", role: "operator" }, admin);
  assert.equal(r.status, 200);
  assert.equal(r.body.user.name, "新同事");
  assert.equal((await t.api("POST", "/api/login", { phone: "13600000001", password: "abc123" })).status, 200);
});

test("手机号重复、格式不对、密码太短都不让加", async () => {
  const dup = await t.api("POST", "/api/users", { name: "a", phone: ADMIN.phone, password: "abc123", role: "operator" }, admin);
  assert.equal(dup.status, 400);
  const badPhone = await t.api("POST", "/api/users", { name: "a", phone: "123", password: "abc123", role: "operator" }, admin);
  assert.equal(badPhone.status, 400);
  const shortPw = await t.api("POST", "/api/users", { name: "a", phone: "13600000009", password: "12", role: "operator" }, admin);
  assert.equal(shortPw.status, 400);
});

test("停用后不能登录，已登录的 token 也失效；启用后恢复", async () => {
  const created = await t.api("POST", "/api/users", { name: "临时", phone: "13600000002", password: "abc123", role: "operator" }, admin);
  const id = created.body.user.id;
  const token = await t.login({ phone: "13600000002", password: "abc123" });
  assert.equal((await t.api("PATCH", `/api/users/${id}`, { active: false }, admin)).status, 200);
  assert.equal((await t.api("POST", "/api/login", { phone: "13600000002", password: "abc123" })).status, 401);
  assert.equal((await t.api("GET", "/api/me", undefined, token)).status, 401);
  await t.api("PATCH", `/api/users/${id}`, { active: true }, admin);
  assert.equal((await t.api("GET", "/api/me", undefined, token)).status, 200);
});

test("不能停用或降级最后一个管理员，也不能停用自己", async () => {
  const me = (await t.api("GET", "/api/me", undefined, admin)).body.user;
  assert.equal((await t.api("PATCH", `/api/users/${me.id}`, { active: false }, admin)).status, 400);
  assert.equal((await t.api("PATCH", `/api/users/${me.id}`, { role: "operator" }, admin)).status, 400);
});

test("管理员重置别人密码", async () => {
  const created = await t.api("POST", "/api/users", { name: "忘密码", phone: "13600000003", password: "abc123", role: "operator" }, admin);
  const old = (await t.api("POST", "/api/login", { phone: "13600000003", password: "abc123" })).body.token;
  const r = await t.api("POST", `/api/users/${created.body.user.id}/password`, { password: "reset1" }, admin);
  assert.equal(r.status, 200);
  const login = await t.api("POST", "/api/login", { phone: "13600000003", password: "reset1" });
  assert.equal(login.status, 200);
  assert.equal((await t.api("GET", "/api/recent", undefined, old)).status, 401, "重置密码后旧登录作废");
  assert.equal((await t.api("GET", "/api/recent", undefined, login.body.token)).status, 200);
});

test("改手机号和姓名", async () => {
  const created = await t.api("POST", "/api/users", { name: "改名前", phone: "13600000004", password: "abc123", role: "operator" }, admin);
  const r = await t.api("PATCH", `/api/users/${created.body.user.id}`, { name: "改名后", phone: "13600000005" }, admin);
  assert.equal(r.status, 200);
  assert.equal(r.body.user.name, "改名后");
  assert.equal((await t.api("POST", "/api/login", { phone: "13600000005", password: "abc123" })).status, 200);
});
