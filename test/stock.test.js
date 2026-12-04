"use strict";
// 库存管理：填了领料数的物料按名称 + 颜色 + 单位把各订单的余欠加起来；盘点后修正成实际数，记改前改后。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { assertClose } = require("./helpers/expected");

let t, op;
const saved = []; // 两个订单里各存一个一样的样本货号：{ style, computed }

before(async () => {
  t = await startApp();
  op = await t.login(OPERATOR);
  const packings = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  for (const contractNo of ["FW2728", "SS2829"]) {
    const c = (await t.api("POST", "/api/contracts", { contractNo }, op)).body.contract;
    const doc = FIXTURES[0].build();
    doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
    const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: doc.artNo }, op)).body.style;
    const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    saved.push(r.body);
  }
});
after(async () => { await t.stop(); });

const getStock = async () => (await t.api("GET", "/api/stock", undefined, op)).body.items;
/** 样本第一种面料、第一个色组的那种布在库存里的一行 */
function fabricOf(items) {
  const m = saved[0].style.materials.find((x) => x.kind === "fabric");
  return items.find((it) => it.kind === "fabric" && it.name === m.name && it.color === m.lines[0].color);
}
/** 改一下第 k 个货号第一种面料第一行的领料批次再存 */
async function editFabricBatches(k, change) {
  const doc = structuredClone(saved[k].style);
  change(doc.materials.find((x) => x.kind === "fabric").lines[0].batches);
  const r = await t.api("PUT", `/api/styles/${doc.id}`, { doc, version: doc.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  saved[k] = r.body;
}

test("填了领料数的物料按名称 + 颜色 + 单位把各订单的余欠加起来；领料没填的、工费不算", async () => {
  const items = await getStock();
  assert.ok(items.length);
  assert.ok(!items.some((it) => it.kind === "labor"), "工费不算");
  for (const it of items) {
    assertClose(it.qty, it.sources.reduce((n, s) => n + s.surplus, 0), `${it.name} 结余 = 各处余欠合计`);
    const per = (no) => it.sources.filter((s) => s.contractNo === no).length;
    assert.equal(per("FW2728"), per("SS2829"), `${it.name} 两个订单一样的货号各占一半`);
  }
  const filled = saved.flatMap(({ style, computed }) => style.materials.flatMap((m, i) =>
    (m.kind === "labor" ? [] : m.lines.filter((_, j) => !computed.materials[i].lines[j].pickedDefault))));
  assert.equal(items.reduce((n, it) => n + it.sources.length, 0), filled.length, "填了领料数的物料行每行算一次");
  assert.ok(filled.length < saved.flatMap(({ style }) => style.materials.filter((m) => m.kind !== "labor").flatMap((m) => m.lines)).length,
    "样本里有没填领料数的行");
  assert.ok(fabricOf(items).sources.length >= 2, "两个订单的同一种布合成一行");
});

test("货号里清空领料数，那一行就不算了，结余跟着变", async () => {
  const was = fabricOf(await getStock());
  await editFabricBatches(1, (batches) => batches.splice(0));
  const now = fabricOf(await getStock());
  assert.equal(now.sources.length, was.sources.length - 1);
  assertClose(now.qty, now.sources.reduce((n, s) => n + s.surplus, 0), "结余");
});

test("修正成实际数：记改前、改后、谁改的；以后货号里余欠再变，在修正后的数上跟着变；欠的填负数", async () => {
  const it = fabricOf(await getStock());
  const r = await t.api("POST", "/api/stock/fixes", { key: it.key, qty: "12.5" }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fixed = r.body.items.find((x) => x.key === it.key);
  assertClose(fixed.qty, 12.5, "修正后 = 实际数");
  assertClose(fixed.computed, it.computed, "货号算出来的不变");
  assert.equal(fixed.fixes.length, 1);
  assertClose(fixed.fixes[0].before, it.qty, "改前");
  assertClose(fixed.fixes[0].after, 12.5, "改后");
  assert.ok(fixed.fixes[0].userName, "谁改的");
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM oplog WHERE action = '修正库存'").get().n, 1, "进操作记录");

  await editFabricBatches(0, (batches) => batches.push({ date: "2027-01-02", bolts: null, picked: 10, extraFee: null }));
  assertClose(fabricOf(await getStock()).qty, 22.5, "又领了 10");

  const neg = await t.api("POST", "/api/stock/fixes", { key: it.key, qty: -3 }, op);
  assert.equal(neg.status, 200, JSON.stringify(neg.body));
  const now = neg.body.items.find((x) => x.key === it.key);
  assertClose(now.qty, -3, "欠 3");
  assert.equal(now.fixes.length, 2);

  const same = await t.api("POST", "/api/stock/fixes", { key: it.key, qty: "-3" }, op);
  assert.equal(same.body.items.find((x) => x.key === it.key).fixes.length, 2, "跟现在一样（连点两下）不记");
});

test("修正：实际数量要填数字；找不到的物料 404；没登录不行", async () => {
  const it = fabricOf(await getStock());
  for (const qty of ["", null, "abc"]) {
    assert.equal((await t.api("POST", "/api/stock/fixes", { key: it.key, qty }, op)).status, 400, JSON.stringify(qty));
  }
  assert.equal((await t.api("POST", "/api/stock/fixes", { key: JSON.stringify(["fabric", "没有这种布", "", ""]), qty: 1 }, op)).status, 404);
  assert.equal((await t.api("GET", "/api/stock")).status, 401);
});

test("单耗没填的来源标出来（用料算成 0，领多少都成了余料）", async () => {
  const doc = structuredClone(saved[0].style);
  Object.assign(doc.materials.find((x) => x.kind === "fabric"), { netUse: null, confirmUse: null });
  const r = await t.api("PUT", `/api/styles/${doc.id}`, { doc, version: doc.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 样本里有两种同名同色的布，合在一行：只有改了的那种标出来
  const { sources } = fabricOf(await getStock());
  const missing = sources.filter((s) => s.useMissing);
  assert.ok(missing.length && missing.every((s) => s.styleId === doc.id && s.useMat === 0));
  assert.ok(sources.some((s) => !s.useMissing && s.styleId !== doc.id), "另一个订单的单耗填了");
});
