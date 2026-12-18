"use strict";
// 颜色对照表（中文颜色 ↔ 意大利颜色）：基础信息里加、改、删；货号色组存中文颜色，存了新的一对自动记进对照表；下拉带上对照表。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");

let t, op;
before(async () => {
  t = await startApp();
  op = await t.login(OPERATOR);
});
after(async () => { await t.stop(); });

const pairs = async () => (await t.api("GET", "/api/color-pairs", undefined, op)).body.rows;
const put = (body) => t.api("PUT", "/api/color-pairs", body, op);

test("对照表：带着李娜表的 31 对；加、重复中文不让加、一个意大利文对几个中文、改、删；lookups 带上对照表", async () => {
  const seed = await pairs();
  assert.equal(seed.length, 31);
  assert.deepEqual(seed.filter((p) => p.it === "ROSA POLVERE").map((p) => p.zh), ["86#曙光粉", "381#千禧粉"]);

  assert.equal((await put({ zh: "900#测试红", it: "ROSSO TEST" })).status, 200);
  assert.equal((await put({ zh: "900#测试红", it: "ALTRO" })).status, 400, "中文只能有一个");
  assert.equal((await put({ zh: "901#测试红2", it: "" })).status, 400, "意大利颜色要填");
  assert.equal((await put({ zh: "901#测试红2", it: "ROSSO TEST" })).status, 200, "一个意大利文能对几个中文");
  let rows = await pairs();
  assert.deepEqual(rows.slice(0, 2), [{ zh: "901#测试红2", it: "ROSSO TEST" }, { zh: "900#测试红", it: "ROSSO TEST" }], "新加的排最前面");

  assert.equal((await put({ zh: "900#测试红改", it: "ROSSO TEST", from: "900#测试红" })).status, 200);
  rows = await pairs();
  assert.ok(rows.some((p) => p.zh === "900#测试红改") && !rows.some((p) => p.zh === "900#测试红"));
  rows = (await t.api("DELETE", "/api/color-pairs", { zh: "900#测试红改" }, op)).body.rows;
  assert.ok(!rows.some((p) => p.zh === "900#测试红改"));

  const lk = (await t.api("GET", "/api/lookups", undefined, op)).body;
  assert.deepEqual(lk.colorPairs, rows);
  assert.ok(lk.suggest.colorName.includes("ROSSO TEST"), "意大利文进色组颜色下拉");
  assert.ok(lk.suggest["color.fabric"].includes("901#测试红2") && lk.suggest["color.sewing"].includes("901#测试红2"), "中文进物料颜色下拉");
});

test("货号色组存中文颜色（nameZh），读回来一样；新的一对自动记进对照表，已有的中文不改", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "CP-1" }, op)).body.contract;
  const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: "CP-A" }, op)).body.style;
  const packings = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  const doc = { ...FIXTURES[0].build(), artNo: "CP-A" };
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
  doc.colors[0] = { ...doc.colors[0], name: "VERDE NUOVO", nameZh: "777#新绿" };
  doc.colors[1] = { ...doc.colors[1], name: "ALTRO", nameZh: "86#曙光粉" }; // 中文已经对着 ROSA POLVERE：对照表不改
  const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.style.colors.slice(0, 2).map((x) => [x.name, x.nameZh]), [["VERDE NUOVO", "777#新绿"], ["ALTRO", "86#曙光粉"]]);
  const rows = await pairs();
  assert.deepEqual(rows[0], { zh: "777#新绿", it: "VERDE NUOVO" });
  assert.equal(rows.find((p) => p.zh === "86#曙光粉").it, "ROSA POLVERE");

  // 用到 381#千禧粉：同一个意大利文 ROSA POLVERE 下次先带它
  doc.colors[1] = { ...doc.colors[1], name: "ROSA POLVERE", nameZh: "381#千禧粉" };
  const r2 = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: r.body.style.version }, op);
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal((await pairs()).find((p) => p.it === "ROSA POLVERE").zh, "381#千禧粉");

  const cp = await t.api("POST", `/api/styles/${s.id}/copy`, undefined, op);
  assert.equal(cp.body.style.colors[0].nameZh, "777#新绿", "复制货号带着中文颜色");
});
