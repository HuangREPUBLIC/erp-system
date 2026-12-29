"use strict";
// 采购入库 → 出库 → 库存：入库照采购订单带入、出库照入库带入（未校正），改过的是已校正；
// 库存 = 入库 − 出库 ± 盘点（按采购订单 + 料）；追加订单（ML026A）；入库单、出库单导出。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { startApp, receiveSaved, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { assertClose } = require("./helpers/expected");

let t, op, packings;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const get = async (url) => (await t.api("GET", url, undefined, op)).body;
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

/** 新建订单 + 一个样本货号（出库批次都清掉，看入库怎么带出来） */
async function newContract(contractNo, salesperson) {
  const c = ok(await t.api("POST", "/api/contracts", { contractNo, salesperson }, op)).contract;
  const doc = FIXTURES[0].build();
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
  for (const m of doc.materials) for (const l of m.lines) Object.assign(l, { batches: [], picked: null, bolts: null, extraFee: null });
  const s = ok(await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: doc.artNo }, op)).style;
  ok(await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op));
  return { contract: c, styleId: s.id };
}
const fabricLines = async (styleId) => (await get(`/api/styles/${styleId}`)).style.materials.filter((m) => m.kind === "fabric");
const stockOf = async (poId) => (await get("/api/stock")).items.filter((it) => it.poId === poId);
/** 出库每批一行（页面上合成出库单，这里看每一批） */
const outRows = () => t.services.stock.outbound();

let A, po;
before(async () => {
  t = receiveSaved(await startApp());
  op = await t.login(OPERATOR);
  packings = (await get("/api/packings")).packings;
  A = await newContract("FW2728", "李婧");
  po = ok(await t.api("POST", `/api/contracts/${A.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML026" }, op)).order;
});
after(async () => { await t.stop(); });

test("没入库：入库页照采购订单一模一样带入（未校正），带上季节、业务员；库存里没有", async () => {
  const r = await get(`/api/purchase-orders/${po.id}/receipt`);
  assert.equal(r.order.received, false);
  assert.equal(r.contract.salesperson, "李婧");
  assert.equal(r.rows.length, 4, "两种 CVC棉毛同名同色合一行：2 种布 × 2 色");
  for (const row of r.rows) {
    assert.equal(row.qty, row.ordered, "实收数先照订料数");
    assert.equal(row.checked, false);
    assert.equal(row.saved, false);
    assert.ok(row.price > 0);
  }
  const list = (await get("/api/receipts")).orders;
  const mine = list.find((o) => o.id === po.id);
  assert.equal(mine.receipt, null, "未入库");
  assert.deepEqual([mine.contractNo, mine.salesperson], ["FW2728", "李婧"]);
  assert.equal((await stockOf(po.id)).length, 0);
});

let rows;
test("改一行实收数就入库了：那行已校正，其余照订料数存下（没点保存，不算库存、不带出库）；没填日期记今天；出库照入库按订料数分到各货号物料行（未校正），库存 = 0", async () => {
  const cur = (await get(`/api/purchase-orders/${po.id}/receipt`)).rows;
  const first = cur[0];
  let r = ok(await t.api("PUT", `/api/purchase-orders/${po.id}/receipt`,
    { rows: [{ key: first.key, qty: first.ordered + 20, checked: true }, ...cur.slice(1).map((x) => ({ key: x.key, checked: false }))] }, op));
  rows = r.rows;
  assert.equal(r.order.received, true);
  assert.match(r.order.receivedOn, DATE_RE);
  assert.deepEqual([rows[0].qty, rows[0].checked], [first.ordered + 20, true]);
  assert.ok(rows.slice(1).every((x) => x.saved && !x.checked && x.qty === x.ordered));
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM oplog WHERE action = '入库'").get().n, 1);

  // 出库：同名同色的两条 CVC棉毛按订料数分实收数，合计正好是实收数
  const fabrics = await fabricLines(A.styleId);
  const [kind, name, color] = JSON.parse(first.key);
  assert.equal(kind, "fabric");
  const lines = fabrics.filter((m) => m.name === name).flatMap((m) => m.lines.filter((l) => l.color === color));
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.equal(l.batches.length, 1);
    const b = l.batches[0];
    assert.deepEqual([b.auto, b.po, b.src, b.date], [true, po.id, undefined, r.order.receivedOn], "来源不写 = 本单");
    assert.equal(b.ref, b.picked);
  }
  assertClose(lines.reduce((n, l) => n + l.batches[0].picked, 0), first.ordered + 20, "分下去加起来 = 实收数");

  assert.deepEqual((await stockOf(po.id)).map((it) => [it.name, it.color]), [[name, color]], "没点保存的行不算库存");
  const out = t.services.stock.outbound().filter((x) => x.contractId === A.contract.id);
  assert.ok(out.length && out.every((x) => x.name === name && x.color === color), "没点保存的行不带出库");

  r = ok(await t.api("PUT", `/api/purchase-orders/${po.id}/receipt`, {}, op)); // 其余也点保存
  rows = r.rows;
  const items = await stockOf(po.id);
  assert.equal(items.length, 4);
  for (const it of items) {
    assertClose(it.qty, 0, `${it.name} ${it.color} 全出库了`);
    assert.equal(it.unchecked, true);
    assert.deepEqual([it.contractNo, it.salesperson, it.poNo], ["FW2728", "李婧", "ML026"]);
  }
});

let outRow;
test("采购出库页：一张入库单发到一个工厂是一张出库单（出库单号、入库单号），同一种料几个货号合一行；改数 → 未保存，点保存 → 只读；库存 = 入库 − 出库；改整张单的日期", async () => {
  const slips = (await get(`/api/stock/outbound?contractId=${A.contract.id}`)).slips;
  assert.equal(slips.length, 1);
  assert.deepEqual([slips[0].no, slips[0].inNo, slips[0].poNo, slips[0].factory, slips[0].salesperson], ["出FW2728ML026A", "入FW2728ML026A", "ML026", "惠民惠锦", "李婧"]);
  assert.equal(slips[0].rows.length, 4, "两条同名同色的 CVC棉毛合一行");
  assert.ok(slips[0].rows.some((x) => x.refs.length === 2));
  assert.equal((await get(`/api/stock/outbound?contractId=${A.contract.id}`)).slips[0].no, "出FW2728ML026A", "出库单号排过就不变");

  const out = outRows().filter((x) => x.styleId === A.styleId);
  assert.equal(out.length, 6, "三条面料 × 2 色");
  outRow = out[0];
  assert.deepEqual([outRow.contractNo, outRow.salesperson, outRow.srcNo, outRow.factory, outRow.checked], ["FW2728", "李婧", "ML026", "惠民惠锦", false]);
  assert.ok(outRow.price > 0 && outRow.amount > 0);

  const before = (await get(`/api/styles/${A.styleId}`)).style.version;
  const ref = { materialId: outRow.materialId, colorIdx: outRow.colorIdx, batch: outRow.batch };
  const r = ok(await t.api("PUT", "/api/stock/outbound", { ...ref, qty: outRow.qty - 10 }, op));
  assert.ok(r.slips.length >= 1);
  const now = () => outRows().find((x) => x.materialId === ref.materialId && x.colorIdx === ref.colorIdx);
  assert.deepEqual([now().qty, now().checked, now().ref], [outRow.qty - 10, false, outRow.qty], "改了还没点保存，带入的数留着");
  ok(await t.api("PUT", "/api/stock/outbound", { refs: [ref], checked: true }, op));
  assert.deepEqual([now().qty, now().checked], [outRow.qty - 10, true], "点保存");
  assert.equal((await get(`/api/styles/${A.styleId}`)).style.version, before + 2, "改数、保存各一次：开着货号的人保存时提示刷新");
  const item = (await stockOf(po.id)).find((it) => it.name === outRow.name && it.color === outRow.color);
  assertClose(item.qty, 10, "余 10");
  assertClose(item.amount, 10 * item.price, "金额 = 库存 × 入库均价");

  const refs = outRows().filter((x) => x.styleId === A.styleId).map((x) => ({ materialId: x.materialId, colorIdx: x.colorIdx, batch: x.batch }));
  const d = ok(await t.api("PUT", "/api/stock/outbound/date", { refs, date: "2026-11-05" }, op));
  assert.ok(d.slips.length && outRows().filter((x) => x.styleId === A.styleId).every((x) => x.date === "2026-11-05"));
  // 只回动到的那张合同的单：页面拿它换掉手上这几张，要跟整页重读的一样
  assert.deepEqual(d.pos, [po.id]);
  assert.deepEqual(d.slips, (await get(`/api/stock/outbound?contractId=${A.contract.id}`)).slips.filter((s) => s.po === po.id));
  assert.equal((await t.api("PUT", "/api/stock/outbound/date", { refs, date: "2027/1/5" }, op)).status, 400);
  assert.equal((await t.api("PUT", "/api/stock/outbound/date", { refs, date: "2099-01-01" }, op)).status, 400, "出库日期不能选未来");
  assert.equal((await t.api("PUT", `/api/purchase-orders/${po.id}/receipt`, { receivedOn: "2099-01-01" }, op)).status, 400, "入库日期不能选未来");
  assert.equal((await t.api("PUT", "/api/stock/outbound", { ...ref, batch: 9, qty: 1 }, op)).status, 404);
});

test("入库再改：改过的出库不动，没改的跟着重新分；点「已校正」不改数", async () => {
  const target = rows.find((x) => x.name === outRow.name && x.color === outRow.color);
  ok(await t.api("PUT", `/api/purchase-orders/${po.id}/receipt`, { rows: [{ key: target.key, qty: target.qty + 4 }] }, op));
  const out = outRows().filter((x) => x.styleId === A.styleId);
  const fixed = out.find((x) => x.materialId === outRow.materialId && x.colorIdx === outRow.colorIdx);
  assert.equal(fixed.qty, outRow.qty - 10, "改过的不动");
  const twin = out.filter((x) => x.name === outRow.name && x.color === outRow.color && x !== fixed);
  assert.ok(twin.length && twin.every((x) => !x.checked), "同一行入库分出来的另一条还是带入的");
  const item = (await stockOf(po.id)).find((it) => it.name === outRow.name && it.color === outRow.color);
  assert.ok(item.qty > 10 - 1e-9 && item.qty < 14 + 1e-9, "多入的 4 按份额又分出去一部分");

  const other = out.find((x) => !x.checked);
  const r = ok(await t.api("PUT", "/api/stock/outbound", { materialId: other.materialId, colorIdx: other.colorIdx, batch: other.batch, checked: true }, op));
  assert.ok(r.slips);
  const same = outRows().find((x) => x.materialId === other.materialId && x.colorIdx === other.colorIdx);
  assert.deepEqual([same.qty, same.checked], [other.qty, true]);
});

test("盘点：填实际数（欠的填负数），记改前改后、谁改的；以前按物料汇总的老修正不算；校验", async () => {
  const it = (await stockOf(po.id))[0];
  t.db.prepare("INSERT INTO stock_fixes (item_key, qty_before, qty_after, created_by, created_at) VALUES (?, 0, 99, NULL, 1)")
    .run(JSON.stringify(["fabric", it.name, it.color, it.unit]));
  assertClose((await stockOf(po.id))[0].qty, it.qty, "老格式的修正不算");

  const r = ok(await t.api("POST", "/api/stock/fixes", { key: it.key, qty: "12.5" }, op));
  const fixed = r.items.find((x) => x.key === it.key);
  assertClose(fixed.qty, 12.5);
  assert.equal(fixed.fixes.length, 1);
  assertClose(fixed.fixes[0].before, it.qty);
  assert.ok(fixed.fixes[0].userName);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM oplog WHERE action = '修改库存'").get().n, 1);
  const neg = ok(await t.api("POST", "/api/stock/fixes", { key: it.key, qty: -3 }, op));
  assertClose(neg.items.find((x) => x.key === it.key).qty, -3);
  const same = ok(await t.api("POST", "/api/stock/fixes", { key: it.key, qty: "-3" }, op));
  assert.equal(same.items.find((x) => x.key === it.key).fixes.length, 2, "跟现在一样不记");

  for (const qty of ["", null, "abc"]) assert.equal((await t.api("POST", "/api/stock/fixes", { key: it.key, qty }, op)).status, 400);
  assert.equal((await t.api("POST", "/api/stock/fixes", { key: "[]", qty: 1 }, op)).status, 404);
  assert.equal((await t.api("GET", "/api/stock")).status, 401);
  // 几个码一起改：有一个不对就一个都不改
  const many = [{ key: it.key, qty: 77 }, { key: "[]", qty: 1 }];
  assert.equal((await t.api("POST", "/api/stock/fixes", { items: many }, op)).status, 404);
  assertClose((await stockOf(po.id)).find((x) => x.key === it.key).qty, -3, "前一个也没改");
  ok(await t.api("POST", "/api/stock/fixes", { key: it.key, qty: it.qty }, op)); // 改回去，后面接着用
});

test("出库来源可以选别的订单剩的料：库存从那张单里扣；不认的来源去掉；货号里改出库数就是已校正", async () => {
  const B = await newContract("SS2829", "王芳");
  const left = (await stockOf(po.id)).find((it) => it.name === outRow.name && it.color === outRow.color);
  assert.ok(left.qty > 4);
  const avail = (await get("/api/stock/available")).items;
  assert.ok(avail.some((x) => x.key === left.key), "库存提示里有");

  const doc = (await get(`/api/styles/${B.styleId}`)).style;
  const m = doc.materials.find((x) => x.kind === "fabric" && x.name === outRow.name);
  const l = m.lines.find((x) => x.color === outRow.color);
  l.batches = [{ date: "2026-11-01", bolts: null, picked: 4, extraFee: null, src: po.id }];
  doc.materials.find((x) => x.kind === "sewing").lines[0].batches = [{ date: "", bolts: null, picked: 1, extraFee: null, src: "not-a-po" }];
  const saved = ok(await t.api("PUT", `/api/styles/${B.styleId}`, { doc, version: doc.version }, op)).style;
  assert.equal(saved.materials.find((x) => x.kind === "fabric" && x.name === outRow.name).lines.find((x) => x.color === outRow.color).batches[0].src, po.id);
  assert.equal(saved.materials.find((x) => x.kind === "sewing").lines[0].batches[0].src, undefined, "不认的来源去掉");

  const now = (await stockOf(po.id)).find((it) => it.key === left.key);
  assertClose(now.qty, left.qty - 4, "从 ML026 扣了 4");
  const o = now.outs.find((x) => x.contractNo === "SS2829");
  assert.deepEqual([o.salesperson, o.checked], ["王芳", true]);
});

test("追加（物料卡片上）：先看链上同名物料各行的实裁需要、已采购、缺口；填数新出一张 ML026A（建好就锁住），原单锁住；入库、库存算在原单下；只能删最后一张，删到原单才解锁", async () => {
  const p0 = await get(`/api/purchase-orders/${po.id}`);
  assert.equal(p0.order.frozen, false);
  const was = p0.lines.filter((l) => l.poId === po.id).reduce((n, l) => n + l.orderMat, 0);
  const doc = (await get(`/api/styles/${A.styleId}`)).style;
  const f = doc.materials.find((x) => x.kind === "fabric");
  const key = `${f.id}:${f.lines[0].colorIdx}`;
  const line0 = p0.lines.find((l) => l.key === key);
  const pv = await get(`/api/purchase-orders/${po.id}/append-preview?key=${encodeURIComponent(key)}`);
  assert.deepEqual([pv.rootId, pv.rootNo, pv.supplier, pv.poNo], [po.id, "ML026", "惠民富荣", "ML026A"]);
  assert.ok(pv.rows.length >= f.lines.length && pv.rows.every((r) => r.name === line0.name), "同名的各行都列出来");
  const row = pv.rows.find((r) => r.key === key);
  assertClose(row.bought, line0.orderMat, "已采购 = 原单的数");
  assertClose(row.gap, row.need - row.bought - row.used, "缺口 = 实裁需要 − 已采购 − 已用库存");
  assert.equal((await t.api("GET", `/api/purchase-orders/${po.id}/append-preview?key=x:1`, undefined, op)).status, 400);

  const post = (body) => t.api("POST", `/api/purchase-orders/${po.id}/append`, body, op);
  assert.equal((await post({ poNo: "ml026", lines: [{ key, qty: 5 }] })).status, 400, "编号重了");
  assert.equal((await post({ poNo: "ML026A", lines: [{ key, qty: 0 }] })).status, 400, "没有要追加的数量");
  assert.equal((await post({ poNo: "ML026A", lines: [{ key: "x:1", qty: 5 }] })).status, 400, "不在这条链上");
  const add = ok(await post({ poNo: "ML026A", lines: [{ key, qty: 5 }] })).order;
  assert.equal(add.baseId, po.id);
  assert.equal(add.supplier, "惠民富荣");
  const p1 = await get(`/api/purchase-orders/${po.id}`);
  assert.deepEqual(p1.chain.map((x) => [x.poNo, x.frozen]), [["ML026", true], ["ML026A", true]], "追加单建好就锁住");
  assertClose(p1.lines.reduce((n, l) => n + l.orderMat, 0), was, "原单锁住时的数");
  assert.equal((await t.api("PUT", `/api/purchase-orders/${po.id}`, { drop: [p1.lines[0].key] }, op)).status, 400, "锁住的不能改勾选");

  // 客户加数量：面料单耗加 10%，锁住的都不变，已采购照链上各张相加
  f.netUse = Math.round(f.netUse * 1.1 * 10000) / 10000;
  ok(await t.api("PUT", `/api/styles/${A.styleId}`, { doc, version: doc.version }, op));
  const pa = await get(`/api/purchase-orders/${add.id}`);
  assert.deepEqual(pa.lines.map((l) => [l.key, l.orderMat]), [[key, 5]], "追加单就是填的数");
  const pv2 = await get(`/api/purchase-orders/${add.id}/append-preview?key=${encodeURIComponent(key)}`);
  assertClose(pv2.rows.find((r) => r.key === key).bought, line0.orderMat + 5, "已采购 = 原单 + 追加单");
  assert.equal(pv2.poNo, "ML026B");
  assert.equal((await t.api("GET", `/api/purchase-orders/${add.id}/export`, undefined, op)).status, 200);

  const rc = await get(`/api/purchase-orders/${add.id}/receipt`);
  assert.equal(rc.rows.length, 1, "追加单的入库只列追加的料");
  ok(await t.api("PUT", `/api/purchase-orders/${add.id}/receipt`, { receivedOn: "2026-11-20" }, op));
  const items = await stockOf(po.id);
  assert.ok(items.every((it) => it.poNo === "ML026"), "追加单的入库算在原单下");
  assert.ok(items.some((it) => it.ins.some((x) => x.poNo === "ML026A")));

  // 再追加一张（:id 用原单也行）；只能删最后一张；删 B 时前一张是追加单，照样锁着；删到 A 原单才解锁
  const add2 = ok(await post({ poNo: "ML026B", lines: [{ key, qty: 2 }] })).order;
  assert.equal((await t.api("DELETE", `/api/purchase-orders/${po.id}`, undefined, op)).status, 400, "后面有追加单");
  assert.equal((await t.api("DELETE", `/api/purchase-orders/${add.id}`, undefined, op)).status, 400, "后面还有 ML026B");
  ok(await t.api("DELETE", `/api/purchase-orders/${add2.id}`, undefined, op));
  assert.deepEqual((await get(`/api/purchase-orders/${po.id}`)).chain.map((x) => [x.poNo, x.frozen]), [["ML026", true], ["ML026A", true]]);
  assert.equal((await t.api("DELETE", `/api/purchase-orders/${add.id}`, undefined, op)).status, 400, "入过库的不能删");
  ok(await t.api("PUT", `/api/purchase-orders/${add.id}/receipt`, { clear: true }, op));
  ok(await t.api("DELETE", `/api/purchase-orders/${add.id}`, undefined, op));
  assert.equal((await get(`/api/purchase-orders/${po.id}`)).order.frozen, false, "删到原单，原单解锁");
});

const readSheet = async (buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer); return wb.worksheets[0]; };

test("导出入库单、出库单：订单号、业务员、名称、单位、数量、单价、金额，同一订单号合并，合计 = 各行取到分相加，制单人", async () => {
  const cur = await get(`/api/purchase-orders/${po.id}/receipt`);
  await t.api("PUT", `/api/purchase-orders/${po.id}/receipt`, { rows: cur.rows.map((x) => ({ key: x.key, checked: true })) }, op);
  const r = await t.api("GET", `/api/purchase-orders/${po.id}/receipt/export`, undefined, op);
  assert.equal(r.status, 200);
  const ws = await readSheet(r.body);
  assert.equal(ws.getCell("A1").value, "入库单");
  assert.equal(ws.getCell("B2").value, "惠民富荣");
  assert.equal(ws.getCell("A3").value, "入库单号：入FW2728ML026A");
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((c) => ws.getRow(4).getCell(c).value), ["订单号", "业务员", "货号", "名称", "单位", "数量", "单价", "金额"]);
  assert.deepEqual([ws.getCell("A5").value, ws.getCell("B5").value, ws.getCell("C5").value], ["ML026", "李婧", "FA10130"]);
  const rc = await get(`/api/purchase-orders/${po.id}/receipt`);
  const n = rc.rows.filter((x) => x.qty).length;
  assert.ok(ws.model.merges.includes(`A5:A${4 + n}`), "订单号合并");
  const sum = rc.rows.reduce((t2, x) => t2 + Math.round(x.qty * x.price * 100) / 100, 0);
  assertClose(ws.getRow(5 + n).getCell(8).value, Math.round(sum * 100) / 100, "合计");
  assert.match(String(ws.getRow(6 + n).getCell(7).value), /^制单人：/);

  const s = (await get(`/api/stock/outbound?contractId=${A.contract.id}`)).slips[0];
  const e = await t.api("GET", `/api/stock/outbound/export?${new URLSearchParams({ po: s.po, factory: s.factory })}`, undefined, op);
  assert.equal(e.status, 200);
  const ws2 = await readSheet(e.body);
  assert.equal(ws2.getCell("A1").value, "出库单");
  assert.equal(ws2.getCell("B2").value, "惠民惠锦");
  assert.equal(ws2.getCell("A3").value, `出库单号：${s.no}　　入库单号：入FW2728ML026A`);
  assert.equal(ws2.getCell("A5").value, "ML026");
  assert.equal((await t.api("GET", `/api/stock/outbound/export?po=x&factory=x`, undefined, op)).status, 409);
  // 导出前先看：跟下载的是同一份表格
  const pv = await get(`/api/sheets/outbound?${new URLSearchParams({ po: s.po, factory: s.factory })}`);
  assert.equal(pv.sheets.length, 1);
  assert.equal(pv.sheets[0].cells.find((c) => c.r === 3 && c.c === 1).v, `出库单号：${s.no}　　入库单号：入FW2728ML026A`);
  assert.ok(pv.styles);
  assert.equal((await t.api("GET", `/api/sheets/receipt?id=${po.id}`, undefined, op)).status, 200);
  assert.equal((await t.api("GET", `/api/sheets/nope`, undefined, op)).status, 404);
  assert.equal((await t.api("GET", `/api/sheets/outbound?po=x&factory=x`, undefined, op)).status, 409);
});

test("照参考表：入库、出库带克重、服装 / 出库工厂、供应商；采购入库、采购出库台账一条一行，公斤数两位小数", async () => {
  const rc = await get(`/api/purchase-orders/${po.id}/receipt`);
  const fab = rc.rows.find((x) => x.kind === "fabric");
  assert.deepEqual([fab.gsm, fab.factory], ["200GSM", "惠民惠锦"]);
  const out = outRows().find((x) => x.styleId === A.styleId && x.srcId === po.id);
  assert.deepEqual([out.supplier, out.gsm, out.factory, out.srcNo], ["惠民富荣", "200GSM", "惠民惠锦", "ML026"]);

  const r = await t.api("GET", `/api/receipts/export?contractId=${A.contract.id}`, undefined, op);
  assert.equal(r.status, 200);
  const ws = await readSheet(r.body);
  assert.equal(ws.getCell("A1").value, "采购入库");
  assert.ok(ws.model.merges.includes("A1:K1"), "标题一行");
  assert.deepEqual(ws.getRow(2).values.slice(1),
    ["入库日期", "合同号", "业务员", "供应商", "采购品名", "颜色", "入库数量", "单位", "采购单价", "采购金额", "服装工厂"]);
  const row = ws.getRow(3);
  const received = rc.rows.filter((x) => x.qty);
  const first = received.find((x) => x.name === row.getCell(5).value && x.color === row.getCell(6).value);
  assert.ok(first, "第一行是入过库的一种料");
  assert.match(row.getCell(1).value, /^\d{1,2}月\d{1,2}日$/);
  const sent = outRows().filter((x) => x.srcId === po.id && x.name === first.name && x.color === first.color);
  assert.deepEqual([...new Set(sent.map((x) => x.factory))], [first.factory]);
  const left = Math.round((first.qty - sent.reduce((n, x) => n + x.qty, 0)) * 100) / 100;
  assert.deepEqual([2, 3, 4, 8, 11].map((c) => row.getCell(c).value), ["ML026", "李婧", "惠民富荣", first.unit, left > 0 ? `${first.factory}、仓库` : first.factory], "服装工厂 = 实际发到的，仓库还剩的也写上");
  assertClose(row.getCell(7).value, first.qty, "入库数量");
  assert.equal(row.getCell(7).numFmt, "0.00", "公斤两位小数");
  assert.equal(row.getCell(9).numFmt, "0.00##", "单价至少两位小数");
  assertClose(row.getCell(10).value, Math.round(first.qty * first.price * 100) / 100, "采购金额");
  let n = 0;
  for (const o of (await get("/api/receipts")).orders.filter((x) => x.contractId === A.contract.id && x.receipt)) {
    n += (await get(`/api/purchase-orders/${o.id}/receipt`)).rows.filter((x) => x.qty).length;
  }
  const names = [];
  ws.eachRow((x) => names.push(x.getCell(1).value));
  assert.equal(names.slice(2).filter((v) => !["小计", "合计"].includes(v)).length, n, "入过库的每行都在");
  assert.equal(names.at(-1), "合计");

  const e = await t.api("GET", `/api/stock/outbound/ledger?contractId=${A.contract.id}`, undefined, op);
  assert.equal(e.status, 200);
  const ws2 = await readSheet(e.body);
  assert.equal(ws2.getCell("A1").value, "采购出库");
  assert.deepEqual(ws2.getRow(2).values.slice(1),
    ["出库日期", "合同号", "业务员", "供应商", "采购品名", "颜色", "出库数量", "单位", "采购单价", "采购金额", "出库工厂"]);
  const outs = outRows().filter((x) => x.contractId === A.contract.id || x.slipContractId === A.contract.id); // 别的季节用了这季的库存也算
  const n2 = new Set(outs.map((x) => JSON.stringify([x.date, x.slipPo, x.factory, x.kind, x.name, x.color, x.unit]))).size;
  assert.ok(n2 < outs.length);
  const labels = [];
  ws2.eachRow((x) => labels.push(x.getCell(1).value));
  assert.equal(labels.slice(2).filter((v) => !["小计", "合计"].includes(v)).length, n2, "不分货号：同一天同一张单同一个工厂的同一种料一行");
  const kg = [...Array(ws2.rowCount - 2).keys()].map((i) => ws2.getRow(3 + i)).find((x) => x.getCell(8).value === "公斤");
  assert.equal(kg.getCell(7).numFmt, "0.00", "公斤两位小数");
  assert.equal(kg.getCell(11).value, "惠民惠锦");

  // 入库单里公斤数是整数也写两位小数
  const slip = await readSheet((await t.api("GET", `/api/purchase-orders/${po.id}/receipt/export`, undefined, op)).body);
  assert.equal(slip.getCell("F5").numFmt, "0.00");
  // 没东西可导
  const empty = ok(await t.api("POST", "/api/contracts", { contractNo: "SS2799" }, op)).contract;
  assert.equal((await t.api("GET", `/api/receipts/export?contractId=${empty.id}`, undefined, op)).status, 409);
  assert.equal((await t.api("GET", `/api/stock/outbound/ledger?contractId=${empty.id}`, undefined, op)).status, 409);
});

test("入库再改、挪走物料行、追加单入库：人填的出库日期、匹数、附加费用留着；挪走的删掉；校正过原单那批照样带追加单的；手填出库的整条不动", async () => {
  const C = await newContract("AW2930", "李婧");
  const p = ok(await t.api("POST", `/api/contracts/${C.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML100" }, op)).order;
  const styleOf = async () => (await get(`/api/styles/${C.styleId}`)).style;
  const lineOf = (doc, x) => doc.materials.find((m) => m.id === x.materialId).lines.find((l) => l.colorIdx === x.colorIdx);
  const outsOf = async () => outRows().filter((x) => x.styleId === C.styleId);
  const at = (rows, x) => rows.filter((y) => y.materialId === x.materialId && y.colorIdx === x.colorIdx);

  // 入库前就手填了出库的一条（老数据那样）：入库不往上带
  let doc = await styleOf();
  const hand = doc.materials.filter((m) => m.kind === "fabric")[2].lines[0];
  hand.batches = [{ date: "2026-10-01", bolts: null, picked: 5, extraFee: null }];
  ok(await t.api("PUT", `/api/styles/${C.styleId}`, { doc, version: doc.version }, op));
  ok(await t.api("PUT", `/api/purchase-orders/${p.id}/receipt`, { receivedOn: "2026-10-01" }, op));
  const [a, b, c] = (await outsOf()).filter((x) => !x.checked);

  // 采购出库页改 a 的日期、货号里给 b 填匹数和附加费用：都还是未校正
  ok(await t.api("PUT", "/api/stock/outbound/date", { refs: [{ materialId: a.materialId, colorIdx: a.colorIdx, batch: a.batch }], date: "2026-10-05" }, op));
  doc = await styleOf();
  Object.assign(lineOf(doc, b).batches[0], { bolts: 7, extraFee: 12 });
  const v = ok(await t.api("PUT", `/api/styles/${C.styleId}`, { doc, version: doc.version }, op)).style.version;
  ok(await t.api("PUT", `/api/purchase-orders/${p.id}/receipt`, {}, op));
  assert.equal((await styleOf()).version, v, "入库没变，货号存过也不重写出库（不会无故提示刷新）");

  // 入库改日期、改数：没人改过的出库日期跟着走，改过的留着；匹数、附加费用留着；数重新分
  const rc = (await get(`/api/purchase-orders/${p.id}/receipt`)).rows.find((x) => x.name === a.name && x.color === a.color);
  ok(await t.api("PUT", `/api/purchase-orders/${p.id}/receipt`, { receivedOn: "2026-10-02", rows: [{ key: rc.key, qty: rc.qty + 3, checked: true }] }, op));
  let outs = await outsOf();
  assert.deepEqual([a, b, c].map((x) => at(outs, x).map((y) => [y.date, y.checked])),
    [[["2026-10-05", false]], [["2026-10-02", false]], [["2026-10-02", false]]]);
  doc = await styleOf();
  assert.deepEqual([lineOf(doc, b).batches[0].bolts, lineOf(doc, b).batches[0].extraFee], [7, 12]);
  assert.deepEqual(doc.materials.filter((m) => m.kind === "fabric")[2].lines[0].batches.map((x) => [x.picked, !!x.auto]), [[5, false]], "手填的整条不动");

  // 原单上把 c 取消勾选：照入库带的那份删掉（入过库的那行留在入库里，算原单的库存）
  ok(await t.api("PUT", `/api/purchase-orders/${p.id}`, { drop: [`${c.materialId}:${c.colorIdx}`] }, op));
  outs = await outsOf();
  assert.equal(at(outs, c).length, 0, "挪走的删掉");

  // a 校正了，再追加（填数）、追加单入库：a 那条照样带上追加单的一批
  const a1 = at(outs, a)[0];
  ok(await t.api("PUT", "/api/stock/outbound", { materialId: a.materialId, colorIdx: a.colorIdx, batch: a1.batch, qty: a1.qty, checked: true }, op));
  const add = ok(await t.api("POST", `/api/purchase-orders/${p.id}/append`, { poNo: "ML100A", lines: [{ key: `${a.materialId}:${a.colorIdx}`, qty: 10 }] }, op)).order;
  ok(await t.api("PUT", `/api/purchase-orders/${add.id}/receipt`, { receivedOn: "2026-10-10" }, op));
  outs = await outsOf();
  assert.deepEqual(at(outs, a).map((y) => [y.date, y.checked, y.qty]), [["2026-10-05", true, a1.qty], ["2026-10-10", false, 10]], "校正过的只挡原单那份");
  for (const it of await stockOf(p.id)) assert.ok(it.qty > -1e-9, `${it.name} ${it.color} 没有多扣`);
});

test("撤销入库：有存过的出库先拦，出库撤销了才能撤；入库清掉，照入库带出来的出库一起删；复制货号不带出库", async () => {
  const no = await t.api("PUT", `/api/purchase-orders/${po.id}/receipt`, { clear: true }, op);
  assert.equal(no.status, 400);
  assert.match(no.body.error, /这批入库已经出库了，先去出库页撤销 出/);
  const saved = (await get(`/api/stock/outbound?contractId=${A.contract.id}`)).slips.filter((s) => s.po === po.id && s.saved);
  assert.ok(saved.length, "有存过的出库");
  for (const s of saved.sort((a, b) => b.man - a.man)) { // 后加的先撤
    const r = ok(await t.api("DELETE", "/api/stock/outbound/batches", { refs: s.rows.flatMap((x) => x.refs), contractId: A.contract.id }, op));
    const back = r.slips.find((x) => x.key === s.key);
    assert.ok(!back || (!back.saved && back.rows.every((x) => !x.checked)), "照入库带的回到没保存");
  }
  ok(await t.api("PUT", `/api/purchase-orders/${po.id}/receipt`, { clear: true }, op));
  const r = await get(`/api/purchase-orders/${po.id}/receipt`);
  assert.equal(r.order.received, false);
  assert.ok(r.rows.every((x) => !x.saved && x.qty === x.ordered));
  const out = outRows().filter((x) => x.styleId === A.styleId);
  assert.equal(out.length, 0, "入库撤了，出库页不再列（没入库就没有出库）");
  const kept = (await get(`/api/styles/${A.styleId}`)).style.materials.flatMap((m) => m.lines.flatMap((l) => l.batches));
  assert.equal(kept.filter((b) => b.po === po.id).length, 0, "出库先撤了，货号里不留这批入库带的出库");
  const copy = ok(await t.api("POST", `/api/styles/${A.styleId}/copy`, {}, op));
  const c = copy.style || copy;
  assert.ok(c.materials.every((m) => m.lines.every((l) => !l.batches.length && !l.poId)));
});

test("入库按货号分行：几个货号用同一种料各一行，出库照各自的实收带；以前没分货号存的按订料数分开；入库单号 = 季节 + 字头 + 流水", async () => {
  const D = await newContract("SS3031", "王芳");
  const doc = FIXTURES[0].build();
  doc.artNo = "FA99999";
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
  for (const m of doc.materials) for (const l of m.lines) Object.assign(l, { batches: [], picked: null, bolts: null, extraFee: null });
  const s2 = ok(await t.api("POST", `/api/contracts/${D.contract.id}/styles`, { artNo: doc.artNo }, op)).style;
  ok(await t.api("PUT", `/api/styles/${s2.id}`, { doc, version: s2.version }, op));
  const p = ok(await t.api("POST", `/api/contracts/${D.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML300" }, op)).order;
  let r = await get(`/api/purchase-orders/${p.id}/receipt`);
  assert.equal(r.rows.length, 8, "4 种料 × 2 个货号");
  const [x] = r.rows;
  const arts = r.rows.map((z) => z.artNo);
  assert.deepEqual(arts, [...arts].sort(), "先按货号 A-Z");
  assert.deepEqual([...new Set(arts)], ["FA10130", "FA99999"]);
  const y = r.rows.find((w) => w.artNo !== x.artNo && w.group === x.group); // 同一种料另一个货号那行

  r = ok(await t.api("PUT", `/api/purchase-orders/${p.id}/receipt`, { receivedOn: "2026-11-01", rows: [{ key: x.key, qty: x.ordered + 10, checked: true }] }, op));
  assert.equal(r.order.receiptNo, "入SS3031ML300");
  assert.equal((await get("/api/receipts")).orders.find((o) => o.id === p.id).receipt.no, "入SS3031ML300");
  const sumOf = (styleId) => outRows().filter((o) => o.styleId === styleId && o.name === x.name && o.color === x.color).reduce((n, o) => n + o.qty, 0);
  assertClose(sumOf(x.styleId), x.ordered + 10, "这个货号的出库 = 它自己的实收");
  assertClose(sumOf(y.styleId), y.ordered, "另一个货号照它的订料数");

  t.db.prepare("UPDATE purchase_orders SET receipts = ? WHERE id = ?")
    .run(JSON.stringify([{ date: "2026-11-01", rows: [{ kind: x.kind, name: x.name, color: x.color, unit: x.unit, price: x.price, qty: 100, checked: false }] }]), p.id);
  r = await get(`/api/purchase-orders/${p.id}/receipt`);
  const got = r.rows.filter((q) => q.group === x.group);
  assert.ok(got.every((q) => q.saved) && r.rows.filter((q) => q.group !== x.group).every((q) => !q.saved));
  assertClose(got.reduce((n, q) => n + q.qty, 0), 100, "老的一行按订料数分到两个货号");
  assertClose(got[0].qty / got[1].qty, got[0].ordered / got[1].ordered, "按订料数的比例");
});
