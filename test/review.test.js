"use strict";
// 审核流转：提交 → 通过 / 驳回 / 撤回；每一步写操作记录、发通知。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, ADMIN, OPERATOR } = require("./helpers/app");

let t, admin, op, contractId;
before(async () => {
  t = await startApp();
  admin = await t.login(ADMIN);
  op = await t.login(OPERATOR);
  contractId = (await t.api("POST", "/api/contracts", { contractNo: "RV-1" }, op)).body.contract.id;
});
after(async () => { await t.stop(); });

async function newStyle(artNo) {
  return (await t.api("POST", `/api/contracts/${contractId}/styles`, { artNo }, op)).body.style;
}
const act = (id, action, version, token, extra = {}) =>
  t.api("POST", `/api/styles/${id}/${action}`, { version, ...extra }, token);

test("提交后变待审核，出现在审核列表里，管理员收到通知", async () => {
  const s = await newStyle("RV-A");
  const r = await act(s.id, "submit", s.version, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.style.status, "pending");
  const list = (await t.api("GET", "/api/reviews", undefined, admin)).body.styles;
  const row = list.find((x) => x.id === s.id);
  assert.ok(row);
  assert.equal(row.contractNo, "RV-1");
  assert.equal(row.submittedByName, "测试操作员");
  const n = (await t.api("GET", "/api/notifications", undefined, admin)).body;
  assert.ok(n.unread >= 1);
  assert.match(n.list[0].text, /RV-A/);
});

test("操作员不能审核，也看不到审核列表", async () => {
  const s = await newStyle("RV-B");
  const p = (await act(s.id, "submit", s.version, op)).body.style;
  assert.equal((await act(s.id, "approve", p.version, op)).status, 403);
  assert.equal((await t.api("GET", "/api/reviews", undefined, op)).status, 403);
});

test("通过后锁定；操作员收到通知；管理员撤回审核后回到草稿", async () => {
  const s = await newStyle("RV-C");
  const p = (await act(s.id, "submit", s.version, op)).body.style;
  const a = await act(s.id, "approve", p.version, admin);
  assert.equal(a.status, 200);
  assert.equal(a.body.style.status, "approved");
  // 已通过：不能保存
  const save = await t.api("PUT", `/api/styles/${s.id}`, { doc: a.body.style, version: a.body.style.version }, op);
  assert.equal(save.status, 409);
  const n = (await t.api("GET", "/api/notifications", undefined, op)).body;
  assert.ok(n.list.some((x) => /通过/.test(x.text) && /RV-C/.test(x.text)));
  // 操作员不能撤回审核
  assert.equal((await act(s.id, "reopen", a.body.style.version, op)).status, 403);
  const re = await act(s.id, "reopen", a.body.style.version, admin);
  assert.equal(re.body.style.status, "draft");
});

test("驳回必须写原因；驳回后是草稿并带原因，再提交时原因清掉", async () => {
  const s = await newStyle("RV-D");
  const p = (await act(s.id, "submit", s.version, op)).body.style;
  assert.equal((await act(s.id, "reject", p.version, admin, { reason: "  " })).status, 400);
  const rj = await act(s.id, "reject", p.version, admin, { reason: "配比不对" });
  assert.equal(rj.body.style.status, "draft");
  assert.equal(rj.body.style.rejectReason, "配比不对");
  const again = await act(s.id, "submit", rj.body.style.version, op);
  assert.equal(again.body.style.rejectReason, null);
});

test("只有提交人能撤回待审核的提交", async () => {
  const s = await newStyle("RV-E");
  const p = (await act(s.id, "submit", s.version, op)).body.style;
  assert.equal((await act(s.id, "withdraw", p.version, admin)).status, 403);
  const w = await act(s.id, "withdraw", p.version, op);
  assert.equal(w.body.style.status, "draft");
});

test("状态不对或版本号过期都拒绝", async () => {
  const s = await newStyle("RV-F");
  assert.equal((await act(s.id, "approve", s.version, admin)).status, 409, "草稿不能直接通过");
  await act(s.id, "submit", s.version, op);
  assert.equal((await act(s.id, "withdraw", s.version, op)).status, 409, "版本号过期");
});

test("每一步都写操作记录", async () => {
  const s = await newStyle("RV-G");
  const p = (await act(s.id, "submit", s.version, op)).body.style;
  const rj = (await act(s.id, "reject", p.version, admin, { reason: "再看看" })).body.style;
  const p2 = (await act(s.id, "submit", rj.version, op)).body.style;
  await act(s.id, "approve", p2.version, admin);
  const log = (await t.api("GET", `/api/styles/${s.id}/log`, undefined, op)).body.log.map((l) => l.action);
  assert.deepEqual(log, ["审核通过", "提交审核", "驳回", "提交审核", "新建货号"]);
});

test("通知可以标为已读", async () => {
  const before = (await t.api("GET", "/api/notifications", undefined, admin)).body.unread;
  assert.ok(before > 0);
  await t.api("POST", "/api/notifications/read", {}, admin);
  assert.equal((await t.api("GET", "/api/notifications", undefined, admin)).body.unread, 0);
});
