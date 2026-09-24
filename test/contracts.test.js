"use strict";
// 合同与分数方案。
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

// 直接往库里插一个货号，用来造「有待审核/已通过货号」的场景（货号接口在后面的任务里测）
function insertStyle(contractId, artNo, status) {
  const now = Date.now();
  t.db.prepare(`INSERT INTO styles (id, contract_id, seq, art_no, status, created_at, updated_at)
                VALUES (?, ?, 1, ?, ?, ?, ?)`).run(`s-${artNo}`, contractId, artNo, status, now, now);
}

test("新建合同自动带默认 6 种分数，顺序跟 Excel 订单表一致", async () => {
  const r = await t.api("POST", "/api/contracts", { contractNo: "FW2728", customer: "EXTRA", salesperson: "业务员A" }, op);
  assert.equal(r.status, 200);
  const d = await t.api("GET", `/api/contracts/${r.body.contract.id}`, undefined, op);
  assert.deepEqual(d.body.packings.map((p) => p.name), [
    "意大利胶袋正配AB", "意大利胶袋非正配PB", "希腊胶袋非正配PB",
    "意大利纸盒正配AS", "意大利纸盒非正配PS", "希腊纸盒非正配PS",
  ]);
  assert.deepEqual(d.body.packings.map((p) => `${p.pack}/${p.mode}`), [
    "bag/ratio", "bag/free", "bag/free", "box/ratio", "box/free", "box/free",
  ]);
});

test("合同号必填且不能重复", async () => {
  assert.equal((await t.api("POST", "/api/contracts", { contractNo: "" }, op)).status, 400);
  await t.api("POST", "/api/contracts", { contractNo: "DUP-1" }, op);
  assert.equal((await t.api("POST", "/api/contracts", { contractNo: "DUP-1" }, op)).status, 400);
});

test("改抬头信息", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "EDIT-1" }, op)).body.contract;
  const r = await t.api("PATCH", `/api/contracts/${c.id}`, { customer: "新客户", remark: "备注" }, op);
  assert.equal(r.status, 200);
  assert.equal(r.body.contract.customer, "新客户");
  assert.equal(r.body.contract.contractNo, "EDIT-1");
});

test("改分数方案：可增删改；有待审核或已通过的货号时锁定", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "PK-1" }, op)).body.contract;
  const cur = (await t.api("GET", `/api/contracts/${c.id}`, undefined, op)).body.packings;
  const next = [
    ...cur.slice(0, 2).map((p) => ({ id: p.id, name: p.name, code: p.code, pack: p.pack, mode: p.mode })),
    { name: "西班牙胶袋非正配PB", code: "PB", pack: "bag", mode: "free" },
  ];
  const r = await t.api("PUT", `/api/contracts/${c.id}/packings`, { packings: next }, op);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.packings.map((p) => p.name), ["意大利胶袋正配AB", "意大利胶袋非正配PB", "西班牙胶袋非正配PB"]);
  assert.equal(r.body.packings[0].id, cur[0].id, "原有的分数保留 id，货号里填过的数量不丢");

  const bad = await t.api("PUT", `/api/contracts/${c.id}/packings`, { packings: [{ name: "x", pack: "cup", mode: "free" }] }, op);
  assert.equal(bad.status, 400);

  insertStyle(c.id, "LOCK-1", "pending");
  const locked = await t.api("PUT", `/api/contracts/${c.id}/packings`, { packings: next }, op);
  assert.equal(locked.status, 409);
  const d = (await t.api("GET", `/api/contracts/${c.id}`, undefined, op)).body;
  assert.equal(d.packingsLocked, true);
});

test("列表带货号数和各状态数，能按合同号或货号搜索", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "LIST-9" }, op)).body.contract;
  insertStyle(c.id, "ART-777", "approved");
  const all = (await t.api("GET", "/api/contracts", undefined, op)).body.contracts;
  const row = all.find((x) => x.id === c.id);
  assert.equal(row.styleCount, 1);
  assert.equal(row.counts.approved, 1);
  const byArt = (await t.api("GET", "/api/contracts?q=ART-77", undefined, op)).body.contracts;
  assert.deepEqual(byArt.map((x) => x.contractNo), ["LIST-9"]);
  const byNo = (await t.api("GET", "/api/contracts?q=list-9", undefined, op)).body.contracts;
  assert.deepEqual(byNo.map((x) => x.contractNo), ["LIST-9"]);
  // % 和 _ 按普通字符搜，不当通配符
  assert.equal((await t.api("GET", "/api/contracts?q=%25", undefined, op)).body.contracts.length, 0);
});

test("删合同：操作员只能删全是草稿的，管理员都能删", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "DEL-1" }, op)).body.contract;
  insertStyle(c.id, "DEL-A", "approved");
  assert.equal((await t.api("DELETE", `/api/contracts/${c.id}`, undefined, op)).status, 403);
  assert.equal((await t.api("DELETE", `/api/contracts/${c.id}`, undefined, admin)).status, 200);
  assert.equal((await t.api("GET", `/api/contracts/${c.id}`, undefined, admin)).status, 404);

  const c2 = (await t.api("POST", "/api/contracts", { contractNo: "DEL-2" }, op)).body.contract;
  insertStyle(c2.id, "DEL-B", "draft");
  assert.equal((await t.api("DELETE", `/api/contracts/${c2.id}`, undefined, op)).status, 200);
});
