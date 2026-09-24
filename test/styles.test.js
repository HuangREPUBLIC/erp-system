"use strict";
// 货号读写：整份保存、读回、版本冲突、草稿才能改、复制、删除、校验。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, ADMIN, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { assertClose } = require("./helpers/expected");

let t, admin, op, contract, packings;
before(async () => {
  t = await startApp();
  admin = await t.login(ADMIN);
  op = await t.login(OPERATOR);
  contract = (await t.api("POST", "/api/contracts", { contractNo: "FW2728" }, op)).body.contract;
  packings = (await t.api("GET", `/api/contracts/${contract.id}`, undefined, op)).body.packings;
});
after(async () => { await t.stop(); });

/** 测试样本里的分数 id 是 p1..p6，换成这个合同真实的分数 id（按顺序对应） */
function withRealPackings(doc) {
  return { ...doc, packings: doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id })) };
}

/** 比较录入内容时去掉服务器生成的字段 */
function strip(doc) {
  return {
    ...doc,
    id: undefined, contractId: undefined, version: undefined, status: undefined, seq: undefined,
    createdAt: undefined, updatedAt: undefined, createdBy: undefined, updatedBy: undefined,
    submittedBy: undefined, submittedAt: undefined, reviewedBy: undefined, reviewedAt: undefined,
    rejectReason: undefined,
    packings: doc.packings.map((p) => ({ packingId: p.packingId, target: p.target, qty: p.qty })),
    materials: doc.materials.map((m) => ({ ...m, id: undefined, seq: undefined })),
  };
}

async function createStyle(artNo, token = op) {
  const r = await t.api("POST", `/api/contracts/${contract.id}/styles`, { artNo }, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.style;
}

async function saveFixture(style, fixture = FIXTURES[0], token = op) {
  // 货号沿用这个货号自己的，别跟样本里的 FA10130 撞名
  const doc = { ...withRealPackings(fixture.build()), artNo: style.artNo };
  return t.api("PUT", `/api/styles/${style.id}`, { doc, version: style.version }, token);
}

test("新建货号是空草稿，货号在同一合同里不能重复", async () => {
  const s = await createStyle("NEW-1");
  assert.equal(s.status, "draft");
  assert.deepEqual(s.colors, []);
  assert.equal(s.packings.length, 6, "合同的每种分数都带出来，数量为空");
  const dup = await t.api("POST", `/api/contracts/${contract.id}/styles`, { artNo: "NEW-1" }, op);
  assert.equal(dup.status, 400);
});

test("保存 FA10130 整份数据，读回一致，服务器算出的决算跟 Excel 一样", async () => {
  const s = await createStyle("FA10130");
  const r = await saveFixture(s);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.style.version, s.version + 1);
  const got = await t.api("GET", `/api/styles/${s.id}`, undefined, op);
  const want = withRealPackings(FIXTURES[0].build());
  assert.deepEqual(strip(got.body.style), strip({ ...want, packings: want.packings }));
  assertClose(got.body.computed.costing.bagCost, 40.6530895308642, "胶袋决算");
  assertClose(got.body.computed.costing.boxCost, 42.8430895308642, "纸盒决算");
  assert.equal(got.body.contract.contractNo, "FW2728");
});

test("版本号不对（别人刚改过）返回 409", async () => {
  const s = await createStyle("VER-1");
  await saveFixture(s);
  const stale = await saveFixture(s); // 还拿着旧版本号
  assert.equal(stale.status, 409);
});

test("待审核、已通过的货号不能保存", async () => {
  const s = await createStyle("LOCK-2");
  t.db.prepare("UPDATE styles SET status = 'pending' WHERE id = ?").run(s.id);
  assert.equal((await saveFixture(s)).status, 409);
});

test("校验：负的附加费用、未知尺码、超过 4 个色组都不让存", async () => {
  const s = await createStyle("BAD-1");
  const base = withRealPackings(FIXTURES[0].build());

  const neg = structuredClone(base);
  neg.materials[7].lines[0].extraFee = -1;
  const r1 = await t.api("PUT", `/api/styles/${s.id}`, { doc: neg, version: s.version }, op);
  assert.equal(r1.status, 400);
  assert.match(r1.body.error, /附加费用/);

  const badSize = { ...structuredClone(base), sizes: ["XS", "XXXXL"] };
  assert.equal((await t.api("PUT", `/api/styles/${s.id}`, { doc: badSize, version: s.version }, op)).status, 400);

  const five = structuredClone(base);
  five.colors = [1, 2, 3, 4, 5].map((idx) => ({ idx, name: `C${idx}`, ratio: {}, extraCut: 0 }));
  assert.equal((await t.api("PUT", `/api/styles/${s.id}`, { doc: five, version: s.version }, op)).status, 400);
});

test("复制货号：新货号带「-副本」、是草稿、数据一样", async () => {
  const s = await createStyle("FA10131");
  await saveFixture(s, FIXTURES[1]);
  const r = await t.api("POST", `/api/styles/${s.id}/copy`, {}, op);
  assert.equal(r.status, 200);
  const copy = r.body.style;
  assert.equal(copy.artNo, "FA10131-副本");
  assert.equal(copy.status, "draft");
  const orig = (await t.api("GET", `/api/styles/${s.id}`, undefined, op)).body.style;
  assert.deepEqual(strip({ ...copy, artNo: orig.artNo }), strip(orig));
  // 再复制一次不会撞名
  const again = await t.api("POST", `/api/styles/${s.id}/copy`, {}, op);
  assert.equal(again.body.style.artNo, "FA10131-副本2");
});

test("删除：操作员只能删草稿，管理员都能删；合同详情里带件数", async () => {
  const s = await createStyle("DEL-S");
  await saveFixture(s);
  const detail = (await t.api("GET", `/api/contracts/${contract.id}`, undefined, op)).body;
  const card = detail.styles.find((x) => x.id === s.id);
  assert.equal(card.total, 4014);
  assert.equal(card.boxes, 223);

  t.db.prepare("UPDATE styles SET status = 'approved' WHERE id = ?").run(s.id);
  assert.equal((await t.api("DELETE", `/api/styles/${s.id}`, undefined, op)).status, 403);
  assert.equal((await t.api("DELETE", `/api/styles/${s.id}`, undefined, admin)).status, 200);
  assert.equal((await t.api("GET", `/api/styles/${s.id}`, undefined, admin)).status, 404);
});

test("三张表预览接口：面料表、订单表、唛头表 + 样式表", async () => {
  const s = await createStyle("SHEET-1");
  await saveFixture(s);
  const r = await t.api("GET", `/api/styles/${s.id}/sheets`, undefined, op);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.sheets.map((x) => x.name), ["面料表", "订单表", "唛头表"]);
  assert.ok(r.body.styles.f_title.font);
  const order = r.body.sheets[1];
  assert.ok(order.cells.some((c) => c.r === 9 && c.c === 5 && c.v === 223), "订单表总箱数 223");
});

test("最近改过的草稿：最新保存的在最前，带合同号、修改人、件数", async () => {
  const s = await createStyle("RECENT-1");
  await saveFixture(s);
  const list = (await t.api("GET", "/api/drafts", undefined, op)).body.styles;
  assert.equal(list[0].id, s.id);
  assert.equal(list[0].contractNo, "FW2728");
  assert.equal(list[0].updatedByName, "测试操作员");
  assert.equal(list[0].total, 4014);
});

test("操作记录", async () => {
  const s = await createStyle("LOG-1");
  const r1 = await saveFixture(s);
  await saveFixture(r1.body.style); // 连着再存一次（自动保存）不多出一条
  const log = (await t.api("GET", `/api/styles/${s.id}/log`, undefined, op)).body.log;
  assert.deepEqual(log.map((l) => l.action), ["保存", "新建货号"]);
  assert.equal(log[0].userName, "测试操作员");
});
