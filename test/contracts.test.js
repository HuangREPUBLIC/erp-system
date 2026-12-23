"use strict";
// 订单与包装管理。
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

// 直接往库里插一个空货号（货号接口在 styles.test 里测）
function insertStyle(contractId, artNo) {
  const now = Date.now();
  t.db.prepare(`INSERT INTO styles (id, contract_id, seq, art_no, created_at, updated_at)
                VALUES (?, ?, 1, ?, ?, ?)`).run(`s-${artNo}`, contractId, artNo, now, now);
}

test("部署后还开着的老页面（请求不带 X-ERP-Client）只能看、不能改，提示刷新", async () => {
  const headers = { Authorization: `Bearer ${op}`, "Content-Type": "application/json" };
  const w = await fetch(t.base + "/api/contracts", { method: "POST", headers, body: JSON.stringify({ contractNo: "OLD1" }) });
  assert.equal(w.status, 426);
  assert.match((await w.json()).error, /刷新/);
  assert.equal((await fetch(t.base + "/api/packings", { headers })).status, 200);
});

test("包装管理一开始带默认 6 种分数，顺序跟 Excel 订单表一致；订单详情里不再带分数", async () => {
  const r = await t.api("POST", "/api/contracts", { contractNo: "FW2728", customer: "EXTRA", salesperson: "业务员A" }, op);
  assert.equal(r.status, 200);
  const d = await t.api("GET", `/api/contracts/${r.body.contract.id}`, undefined, op);
  assert.equal(d.body.packings, undefined);
  const pk = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  assert.deepEqual(pk.map((p) => p.name), [
    "意大利胶袋正配AB", "意大利胶袋非正配PB", "希腊胶袋非正配PB",
    "意大利纸盒正配AS", "意大利纸盒非正配PS", "希腊纸盒非正配PS",
  ]);
  assert.deepEqual(pk.map((p) => `${p.pack}/${p.mode}`), [
    "bag/ratio", "bag/free", "bag/free", "box/ratio", "box/free", "box/free",
  ]);
  assert.deepEqual(pk.map((p) => p.styleCount), [0, 0, 0, 0, 0, 0]);
});

test("合同号必填且不能重复", async () => {
  assert.equal((await t.api("POST", "/api/contracts", { contractNo: "" }, op)).status, 400);
  await t.api("POST", "/api/contracts", { contractNo: "DUP-1" }, op);
  assert.equal((await t.api("POST", "/api/contracts", { contractNo: "DUP-1" }, op)).status, 400);
});

test("改抬头信息：记下是谁改的；客户、业务员进下拉词库", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "EDIT-1" }, admin)).body.contract;
  const r = await t.api("PATCH", `/api/contracts/${c.id}`, { customer: "新客户", salesperson: "新业务员", remark: "备注" }, op);
  assert.equal(r.status, 200);
  assert.equal(r.body.contract.customer, "新客户");
  assert.equal(r.body.contract.contractNo, "EDIT-1");
  assert.equal(r.body.contract.remark, undefined, "备注不要了");
  const opName = t.repos.users.byPhone(OPERATOR.phone).name;
  assert.equal(r.body.contract.updatedByName, opName);
  const listed = (await t.api("GET", "/api/contracts", undefined, op)).body.contracts.find((x) => x.id === c.id);
  assert.equal(listed.updatedByName, opName);
  const { suggest } = (await t.api("GET", "/api/lookups", undefined, op)).body;
  assert.ok(suggest.customer.includes("新客户"));
  assert.ok(suggest.salesperson.includes("新业务员"));
});

test("改包装管理：可增删改，原有分数保留 id；所有订单共用", async () => {
  const cur = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  const next = [
    ...cur.slice(0, 2).map((p) => ({ id: p.id, name: p.name, code: p.code, pack: p.pack, mode: p.mode })),
    { name: "西班牙胶袋非正配PB", code: "PB", pack: "bag", mode: "free" },
  ];
  const r = await t.api("PUT", "/api/packings", { packings: next }, op);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.packings.map((p) => p.name), ["意大利胶袋正配AB", "意大利胶袋非正配PB", "西班牙胶袋非正配PB"]);
  assert.equal(r.body.packings[0].id, cur[0].id, "原有的分数保留 id，货号里填过的数量不丢");
  assert.equal((await t.api("PUT", "/api/packings", { packings: [{ name: "x", pack: "cup", mode: "free" }] }, op)).status, 400);
  assert.equal((await t.api("PUT", "/api/packings", { packings: [] }, op)).status, 400);
  assert.equal((await t.api("PUT", `/api/contracts/${cur[0].id}/packings`, { packings: next }, op)).status, 404, "老接口没了");
  const stale = await t.api("PUT", "/api/packings", { packings: next, from: cur.map((p) => p.id) }, op);
  assert.deepEqual([stale.status, stale.body.error], [409, "包装管理刚被别人改过，请重新打开再改"], "开着修改窗口时别人加减过：不存，不把刚加的删掉");
  // 放回去，别影响后面的测试
  await t.api("PUT", "/api/packings", { packings: cur.map(({ styleCount: _n, ...p }) => p) }, op);
});

test("列表带货号数，能按合同号或货号搜索", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "LIST-9" }, op)).body.contract;
  insertStyle(c.id, "ART-777");
  const all = (await t.api("GET", "/api/contracts", undefined, op)).body.contracts;
  const row = all.find((x) => x.id === c.id);
  assert.equal(row.styleCount, 1);
  const byArt = (await t.api("GET", "/api/contracts?q=ART-77", undefined, op)).body.contracts;
  assert.deepEqual(byArt.map((x) => x.contractNo), ["LIST-9"]);
  const byNo = (await t.api("GET", "/api/contracts?q=list-9", undefined, op)).body.contracts;
  assert.deepEqual(byNo.map((x) => x.contractNo), ["LIST-9"]);
  // % 和 _ 按普通字符搜，不当通配符
  assert.equal((await t.api("GET", "/api/contracts?q=%25", undefined, op)).body.contracts.length, 0);
});

test("删合同：还有货号时只有管理员能删；空合同谁都能删", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "DEL-1" }, op)).body.contract;
  insertStyle(c.id, "DEL-A");
  assert.equal((await t.api("DELETE", `/api/contracts/${c.id}`, undefined, op)).status, 403);
  assert.equal((await t.api("DELETE", `/api/contracts/${c.id}`, undefined, admin)).status, 200);
  assert.equal((await t.api("GET", `/api/contracts/${c.id}`, undefined, admin)).status, 404);

  const c2 = (await t.api("POST", "/api/contracts", { contractNo: "DEL-2" }, op)).body.contract;
  assert.equal((await t.api("DELETE", `/api/contracts/${c2.id}`, undefined, op)).status, 200);
});

test("订单详情里每个货号带业务员、工厂、类别、件数、最近改动；新货号业务员默认取季节的；订单不带业务员也能建能改", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "DET1", salesperson: "小王" }, op)).body.contract;
  const none = await t.api("POST", "/api/contracts", { contractNo: "DET2" }, op);
  assert.equal(none.status, 200, JSON.stringify(none.body));
  assert.equal((await t.api("PATCH", `/api/contracts/${none.body.contract.id}`, { customer: "X" }, op)).status, 200);

  const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: "D-1" }, op)).body.style;
  assert.equal(s.salesperson, "小王");
  s.factory = "惠民惠锦"; s.category = "男装普码"; s.salesperson = "小李";
  assert.equal((await t.api("PUT", `/api/styles/${s.id}`, { doc: s, version: s.version }, op)).status, 200);
  const [row] = (await t.api("GET", `/api/contracts/${c.id}`, undefined, op)).body.styles;
  assert.deepEqual([row.salesperson, row.factory, row.category, row.total, row.updatedByName !== "", row.updatedAt > 0], ["小李", "惠民惠锦", "男装普码", 0, true, true]);

  const copy = (await t.api("POST", `/api/styles/${s.id}/copy`, {}, op)).body.style;
  assert.equal(copy.salesperson, "小李", "复制带着业务员");
});

test("较上季：上一季 = 号里两段年份各减 1（SS3132 → SS3031），号以它开头（不分大小写）的别的季节里取货号最多的，带件数合计；能手填上季件数", async () => {
  const cur = (await t.api("POST", "/api/contracts", { contractNo: "SS3132" }, op)).body.contract;
  const detail = async (id = cur.id) => (await t.api("GET", `/api/contracts/${id}`, undefined, op)).body;
  let d = await detail();
  assert.deepEqual([d.prev, d.contract.prevTotal], [null, null]);

  // 手填上季件数：PUT、PATCH 都认，只改传了的；null 清掉；负数、小数不让存
  const r = await t.api("PATCH", `/api/contracts/${cur.id}`, { prevTotal: 7000 }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.contract.prevTotal, r.body.contract.contractNo], [7000, "SS3132"]);
  for (const bad of [-1, 1.5, "x"]) assert.equal((await t.api("PATCH", `/api/contracts/${cur.id}`, { prevTotal: bad }, op)).status, 400);
  assert.equal((await t.api("PATCH", `/api/contracts/${cur.id}`, { customer: "C" }, op)).body.contract.prevTotal, 7000, "改别的不动它");
  assert.equal((await detail()).contract.prevTotal, 7000);
  assert.equal((await t.api("PATCH", `/api/contracts/${cur.id}`, { prevTotal: null }, op)).body.contract.prevTotal, null);

  const season = async (contractNo, arts) => {
    const c = (await t.api("POST", "/api/contracts", { contractNo }, op)).body.contract;
    const styles = [];
    for (const artNo of arts) styles.push((await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo }, op)).body.style);
    return { ...c, styles };
  };
  await season("SS3031", ["PV-1"]);
  await season("FW3031", ["PV-2", "PV-3", "PV-4"]); // 字头不一样，货号再多也不算
  const prev = await season("ss3031 补单", ["PV-5", "PV-6"]);
  const s = prev.styles[0];
  Object.assign(s, { sizes: ["M"], colors: [{ idx: 1, name: "A", ratio: { M: 1 } }] });
  s.packings[0] = { ...s.packings[0], used: true, target: 120 };
  assert.equal((await t.api("PUT", `/api/styles/${s.id}`, { doc: s, version: s.version }, op)).status, 200);
  const total = (await detail(prev.id)).styles.reduce((n, x) => n + x.total, 0);
  assert.ok(total > 0);
  d = await detail();
  assert.deepEqual(d.prev, { id: prev.id, contractNo: "ss3031 补单", total });
  assert.equal((await detail(prev.id)).prev, null, "SS3031 的上一季 SS2930 没有");
});

test("下拉词库只增不减：订单删了，用过的客户、业务员还在下拉里", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "GONE-1", customer: "删掉的客户", salesperson: "删掉的业务员" }, op)).body.contract;
  assert.ok((await t.api("GET", "/api/lookups", undefined, op)).body.suggest.customer.includes("删掉的客户"));
  const del = await t.api("DELETE", `/api/contracts/${c.id}`, undefined, admin);
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const { suggest } = (await t.api("GET", "/api/lookups", undefined, op)).body;
  assert.ok(suggest.customer.includes("删掉的客户") && suggest.salesperson.includes("删掉的业务员"));
});
