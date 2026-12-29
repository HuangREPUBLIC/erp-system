"use strict";
// 物料页生成采购合同、使用库存（少订）、按码入库 / 出库 / 库存、按码追加、导出整个订单选表、单据上的业务员按货号。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, receiveSaved, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { assertClose } = require("./helpers/expected");
const { computeStyle } = require("../shared/calc");

let t, op, packings;
const call = (method, url, body) => t.api(method, url, body, op);
const get = async (url) => (await call("GET", url)).body;
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const keysOf = (m) => m.lines.map((l) => `${m.id}:${l.colorIdx == null ? "" : l.colorIdx}`);
const styleOf = async (id) => (await get(`/api/styles/${id}`)).style;
const stockOf = async (poId) => (await get("/api/stock")).items.filter((it) => it.poId === poId);

/** 新季节 + 一个样本货号（出库批次清掉），货号业务员 sp */
async function season(contractNo, sp) {
  const c = ok(await call("POST", "/api/contracts", { contractNo, salesperson: "李婧" })).contract;
  const doc = FIXTURES[0].build();
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
  for (const m of doc.materials) for (const l of m.lines) Object.assign(l, { batches: [], picked: null, bolts: null, extraFee: null });
  doc.salesperson = sp;
  const s = ok(await call("POST", `/api/contracts/${c.id}/styles`, { artNo: doc.artNo })).style;
  return { contract: c, style: ok(await call("PUT", `/api/styles/${s.id}`, { doc, version: s.version })).style };
}

let S, f0, f1, ml001;
before(async () => {
  t = receiveSaved(await startApp());
  op = await t.login(OPERATOR);
  packings = (await get("/api/packings")).packings;
  S = await season("PF2701", "王芳");
  [f0, f1] = S.style.materials.filter((m) => m.kind === "fabric");
});
after(async () => { await t.stop(); });

test("物料页生成采购合同：列没进采购合同的行和各类默认号；勾的行要同季节、没进采购合同、同供应商；负责人 = 第一个勾的货号的业务员", async () => {
  const open = await get(`/api/contracts/${S.contract.id}/open-lines`);
  assert.deepEqual(open.nextNos, { fabric: "ML001", sewing: "CFL001", packing: "BFL001", print: "XY001" });
  assert.ok(open.lines.length && open.lines.every((l) => l.kind !== "labor" && l.stockUsed === 0 && l.orderMat === l.need));
  const po = (body) => call("POST", `/api/contracts/${S.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML001", ...body });
  assert.match((await po({ keys: [] })).body.error, /没有要采购的物料/);
  assert.match((await po({ keys: ["nope:1"] })).body.error, /不在这个季节/);
  assert.match((await po({ supplier: "别家", keys: keysOf(f0) })).body.error, /只能一个供应商/);
  ml001 = ok(await po({ keys: keysOf(f0) })).order;
  assert.equal(ml001.owner, "王芳");
  const fabrics = (await styleOf(S.style.id)).materials.filter((m) => m.kind === "fabric");
  assert.deepEqual(fabrics.map((m) => m.lines.map((l) => l.poId || null)), [[ml001.id, ml001.id], [null, null], [null, null]], "只挂勾的行");
  assert.match((await po({ poNo: "ML002", keys: keysOf(f0) })).body.error, /已经进了别的采购合同/);
  assert.equal((await po({ poNo: "ml001", keys: keysOf(f1) })).status, 400, "合同号重了");
  assert.equal((await get(`/api/contracts/${S.contract.id}/open-lines`)).nextNos.fabric, "ML002");
});

test("使用库存：批次存 use / price；采购数 = 需要 − 已用库存，用光的不进合同；库存从来源单扣；用过库存的行入库照样带出库", async () => {
  ok(await call("PUT", `/api/purchase-orders/${ml001.id}/receipt`, {}));
  // 出库少出 20：ML001 剩 20 公斤 341#奶茶
  const out = t.services.stock.outbound().find((x) => x.styleId === S.style.id && x.materialId === f0.id && x.colorIdx === 1);
  ok(await call("PUT", "/api/stock/outbound", { materialId: f0.id, colorIdx: 1, batch: out.batch, qty: out.qty - 20, checked: true }));
  const left = async () => (await stockOf(ml001.id)).find((it) => it.color === "341#奶茶").qty;
  assertClose(await left(), 20);

  let doc = await styleOf(S.style.id);
  const m1 = doc.materials.find((m) => m.id === f1.id);
  const open0 = (await get(`/api/contracts/${S.contract.id}/open-lines`)).lines;
  const need2 = open0.find((l) => l.key === keysOf(f1)[1]).need;
  m1.lines[0].batches = [{ date: "2026-12-01", bolts: null, picked: 10, extraFee: null, src: ml001.id, use: true, price: 39.1234 }];
  m1.lines[1].batches = [{ date: "2026-12-01", bolts: null, picked: need2, extraFee: null, src: ml001.id, use: true, price: 38,
    sizes: "不是数组" }];
  doc = ok(await call("PUT", `/api/styles/${S.style.id}`, { doc, version: doc.version })).style;
  const b = doc.materials.find((m) => m.id === f1.id).lines[0].batches[0];
  assert.deepEqual([b.use, b.price, b.src], [true, 39.1234, ml001.id]);
  assert.equal(doc.materials.find((m) => m.id === f1.id).lines[1].batches[0].sizes, undefined, "sizes 不是数组不存");
  assertClose(await left(), 10, "库存从来源单扣");

  const open = (await get(`/api/contracts/${S.contract.id}/open-lines`)).lines;
  const l1 = open.find((l) => l.key === keysOf(f1)[0]);
  assert.equal(l1.stockUsed, 10);
  assertClose(l1.orderMat, l1.need - 10, "采购数 = 需要 − 已用库存");
  assertClose(l1.amount, l1.orderMat * l1.price);
  assert.equal(open.find((l) => l.key === keysOf(f1)[1]).orderMat, 0);
  const po = (keys, poNo) => call("POST", `/api/contracts/${S.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo, keys });
  assert.match((await po([keysOf(f1)[1]], "ML002")).body.error, /不用采购/);

  const ml002 = ok(await po([keysOf(f1)[0]], "ML002")).order;
  ok(await call("PUT", `/api/purchase-orders/${ml002.id}/receipt`, {}));
  const batches = (await styleOf(S.style.id)).materials.find((m) => m.id === f1.id).lines[0].batches;
  assert.deepEqual(batches.map((x) => [!!x.use, !!x.auto, x.po || null]), [[true, false, null], [false, true, ml002.id]], "用库存那批留着，入库照样带出库");
  assertClose(batches[1].picked, l1.orderMat);
  // 撤销出库不动使用库存那批（货号已经按它少订了）
  const [, ci] = keysOf(f1)[0].split(":").map(Number);
  await call("DELETE", "/api/stock/outbound/batches", { refs: [{ materialId: f1.id, colorIdx: ci, batch: 1 }], contractId: S.contract.id });
  const kept = (await styleOf(S.style.id)).materials.find((m) => m.id === f1.id).lines[0].batches[0];
  assert.deepEqual([kept.use, kept.picked], [true, 10], "使用库存那批还在");
  const cur = await styleOf(S.style.id);
  cur.materials.find((m) => m.id === f1.id).lines[0].batches[0].price = -1;
  assert.match((await call("PUT", `/api/styles/${S.style.id}`, { doc: cur, version: cur.version })).body.error, /单价不能为负数/);
});

let cfl, zip;
test("按码入库：入库行带各码采购数；按码存实收，出库按各行各码采购数分；库存每码一条（名称接尺码）；出库页按码改；导出每码一行", async () => {
  zip = S.style.materials.find((m) => m.bySize && m.name.includes("主标"));
  cfl = ok(await call("POST", `/api/contracts/${S.contract.id}/purchase-orders`, { supplier: zip.supplier, poNo: "CFL001", keys: keysOf(zip) })).order;
  let rc = await get(`/api/purchase-orders/${cfl.id}/receipt`);
  assert.equal(rc.rows.length, 1, "两个色组同色，合一行");
  const row = rc.rows[0];
  assert.deepEqual(row.ordSizes.map((x) => x[0]), S.style.sizes);
  assert.equal(row.ordSizes.reduce((n, x) => n + x[2], 0), row.ordered);
  assert.deepEqual(row.sizes, row.ordSizes, "没存过照各码采购数");

  const want = Object.fromEntries(row.ordSizes.map(([s, , q]) => [s, s === "S" ? q + 2 : q]));
  rc = ok(await call("PUT", `/api/purchase-orders/${cfl.id}/receipt`, { rows: [{ key: row.key, sizes: { S: want.S }, checked: true }] })); // 只传改了的码，别的照旧
  assert.equal(rc.rows[0].qty, row.ordered + 2);
  assert.deepEqual(rc.rows[0].sizes.map((x) => x[2]), S.style.sizes.map((s) => want[s]));

  const lines = (await styleOf(S.style.id)).materials.find((m) => m.id === zip.id).lines;
  for (const s of S.style.sizes) {
    assert.equal(lines.reduce((n, l) => n + l.batches[0].sizes.find((x) => x[0] === s)[2], 0), want[s], `${s} 各行加起来 = 实收`);
  }
  for (const l of lines) assert.equal(l.batches[0].picked, l.batches[0].sizes.reduce((n, x) => n + x[2], 0));

  let items = await stockOf(cfl.id);
  assert.deepEqual(items.map((it) => it.name).sort(), S.style.sizes.map((s) => `${zip.name}${s}`).sort(), "每码一条库存，名称接尺码");
  assert.ok(items.every((it) => Math.abs(it.qty) < 1e-9));

  const slip = (await get(`/api/stock/outbound?contractId=${S.contract.id}`)).slips.find((x) => x.po === cfl.id);
  const r = slip.rows.find((x) => x.name === zip.name);
  assert.deepEqual(r.sizes.map((x) => x[2]), S.style.sizes.map((s) => want[s]), "出库页一种料一行，带各码");
  ok(await call("PUT", "/api/stock/outbound", { refs: r.refs, sizes: { S: want.S - 3 } }));
  items = await stockOf(cfl.id);
  assert.ok(items.every((it) => it.name === `${zip.name}S` || Math.abs(it.qty) < 1e-9), "没传的码照旧");
  assert.equal(items.find((it) => it.name === `${zip.name}S`).qty, 3, "少出的那码留在库存");
  const r2 = (await get(`/api/stock/outbound?contractId=${S.contract.id}`)).slips.find((x) => x.po === cfl.id).rows.find((x) => x.name === zip.name);
  assert.equal(r2.qty, r.qty - 3);
  assert.equal(r2.checked, false, "改了数没点保存");
  ok(await call("PUT", "/api/stock/outbound", { refs: r2.refs, qty: r2.qty + 3 }));
  const r3 = (await get(`/api/stock/outbound?contractId=${S.contract.id}`)).slips.find((x) => x.po === cfl.id).rows.find((x) => x.name === zip.name);
  assert.equal(r3.sizes.reduce((n, x) => n + x[2], 0), r3.qty, "只改总数：各码按比例缩放");

  const sheet = await get(`/api/sheets/receipt?id=${cfl.id}`);
  const names = sheet.sheets[0].cells.filter((c) => typeof c.v === "string" && c.v.startsWith(zip.name)).map((c) => c.v);
  assert.equal(names.length, S.style.sizes.length, "入库单每码一行");
  assert.ok(names.includes(`${zip.name}S UNITO白卡其底黑字`));
  const ledger = await get(`/api/sheets/outboundLedger?contractId=${S.contract.id}`);
  assert.ok(ledger.sheets[0].cells.some((c) => c.v === `${zip.name}XS`), "出库台账每码一行");

  // 只改总数不带各码：按各码采购数的比例分
  // 出库超过库存：拦住，什么都不改
  const over = await call("PUT", "/api/stock/outbound", { refs: r.refs, qty: 1e6 });
  assert.equal(over.status, 400);
  assert.match(over.body.error, /出库、撤销退库都不能超过库存/);
  // 入库改到比已出库的还少：拦住（库存不能变负）
  const bad = await call("PUT", `/api/purchase-orders/${cfl.id}/receipt`, { rows: [{ key: row.key, qty: 1, checked: true }] });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /入库改少不能超过库存/);
  const zero = await call("PUT", `/api/purchase-orders/${cfl.id}/receipt`, { rows: [{ key: row.key, qty: 0, checked: true }] });
  assert.equal(zero.status, 400, "改成 0 也不行");
  ok(await call("PUT", `/api/purchase-orders/${cfl.id}/receipt`, { rows: [{ key: row.key, checked: false }] })); // 点「修改」打开这行不拦
  rc = ok(await call("PUT", `/api/purchase-orders/${cfl.id}/receipt`, { rows: [{ key: row.key, qty: row.ordered + 10 }] }));
  assert.equal(rc.rows[0].sizes.reduce((n, x) => n + x[2], 0), row.ordered + 10);
});

test("按码追加：预览每码的实裁需要、已采购、缺口；按码填数，追加单每码照填的", async () => {
  const key = keysOf(zip)[0];
  const pv = await get(`/api/purchase-orders/${cfl.id}/append-preview?key=${encodeURIComponent(key)}`);
  assert.equal(pv.poNo, "CFL001A");
  const row = pv.rows.find((x) => x.key === key);
  assert.deepEqual(row.sizes.map((x) => x.size), S.style.sizes);
  for (const x of row.sizes) assertClose(x.gap, x.need - x.bought - x.used);
  assert.equal(row.sizes.reduce((n, x) => n + x.bought, 0), row.bought);
  const post = (lines) => call("POST", `/api/purchase-orders/${cfl.id}/append`, { poNo: "CFL001A", lines });
  assert.match((await post([{ key, qty: 5 }])).body.error, /按码填/);
  const add = ok(await post([{ key, sizes: { S: 4, M: 1, ZZ: 9 } }])).order;
  const pa = await get(`/api/purchase-orders/${add.id}`);
  assert.equal(pa.lines.length, 1);
  assert.equal(pa.lines[0].orderMat, 5);
  assert.deepEqual(pa.lines[0].bySize.map((x) => x[2]), S.style.sizes.map((s) => ({ S: 4, M: 1 })[s] || 0));
  const pv2 = await get(`/api/purchase-orders/${cfl.id}/append-preview?key=${encodeURIComponent(key)}`);
  assert.equal(pv2.rows.find((x) => x.key === key).bought, row.bought + 5);
  assert.equal(pv2.poNo, "CFL001B");
});

test("业务员按货号：一张单几个货号业务员不同就「、」连（入库行、入库单、台账、采购合同列表、采购入库列表、库存）", async () => {
  const copy = ok(await call("POST", `/api/styles/${S.style.id}/copy`)).style;
  const doc = await styleOf(copy.id);
  doc.salesperson = "赵六";
  ok(await call("PUT", `/api/styles/${copy.id}`, { doc, version: doc.version }));
  const f2 = (s) => s.materials.filter((m) => m.kind === "fabric")[2];
  const keys = [...keysOf(f2(S.style)), ...keysOf(f2(doc))];
  const po = ok(await call("POST", `/api/contracts/${S.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML003", keys })).order;
  assert.equal(po.owner, "王芳");
  let rc = ok(await call("PUT", `/api/purchase-orders/${po.id}/receipt`, {}));
  rc = ok(await call("PUT", `/api/purchase-orders/${po.id}/receipt`, { rows: rc.rows.map((r) => ({ key: r.key, checked: true })) }));
  assert.deepEqual([...new Set(rc.rows.map((r) => r.salesperson))].sort(), ["王芳", "赵六"]);
  const slip = await get(`/api/sheets/receipt?id=${po.id}`);
  assert.ok(slip.sheets[0].cells.some((c) => c.v === "王芳、赵六"), "入库单");
  const ledger = (await get(`/api/sheets/receiptLedger?contractId=${S.contract.id}`)).sheets[0].cells;
  assert.ok(ledger.some((c) => c.v === "王芳、赵六"), "入库台账同一种料几个货号合一行");
  assert.equal((await get(`/api/receipts?contractId=${S.contract.id}`)).orders.find((o) => o.id === po.id).salesperson, "王芳、赵六");
  assert.equal((await get(`/api/contracts/${S.contract.id}/purchase-orders`)).orders.find((o) => o.id === po.id).salesperson, "王芳、赵六", "采购合同列表（按业务员筛）");
  assert.ok((await stockOf(po.id)).every((it) => it.salesperson === "王芳、赵六"));
  assert.equal((await stockOf(ml001.id))[0].salesperson, "王芳");
});

test("导出整个订单可以只要几种表：types 逗号隔开；一种都没勾 400", async () => {
  const pv = (types) => call("GET", `/api/sheets/contract?id=${S.contract.id}${types === undefined ? "" : `&types=${types}`}`);
  const all = ok(await pv()).sheets.map((s) => s.name);
  const po = ok(await pv("po")).sheets.map((s) => s.name);
  assert.ok(po.length && po.every((n) => n.startsWith("采购订单-")));
  const pk = ok(await pv("packing")).sheets.length, sw = ok(await pv("sewing")).sheets.length;
  assert.ok(sw, "有车缝物料表");
  const extra = ok(await pv("printDetail,schedule,fabricShip,bagBox")).sheets.length;
  assert.equal(all.length, po.length + 2 + 3 * 2 + 2 + sw + pk + extra, "总表 + 成本表 + 两个货号各三张 + 两张物料使用明细表 + 车缝物料 + 包装物料 + 印绣花、面料分厂、胶袋纸盒 + 采购合同");
  assert.deepEqual(ok(await pv("master,mark")).sheets.map((s) => s.name).slice(1).map((n) => n.split("-").pop()), ["唛头表", "唛头表"]);
  assert.match((await pv("")).body.error, /没有勾要导出的表/);
  assert.equal((await pv("nope")).status, 400);
  const file = await call("GET", `/api/contracts/${S.contract.id}/export?types=master`);
  assert.equal(file.status, 200);
  assert.match(decodeURIComponent(file.headers.get("content-disposition")), /-总表-\d{8}-\d{6}\.xlsx/, "文件名写明是哪种表、几点导的");
});

/** 新季节 + 一张面料采购合同（第一种面料的两个色组），返回入库接口地址 */
async function fabricPo(contractNo) {
  const B = await season(contractNo, "王芳");
  const g0 = B.style.materials.find((m) => m.kind === "fabric");
  const po = ok(await call("POST", `/api/contracts/${B.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML001", keys: keysOf(g0) })).order;
  return { B, po, url: `/api/purchase-orders/${po.id}/receipt` };
}
const outsOf = (styleId, color) => t.services.stock.outbound().filter((x) => x.styleId === styleId && x.color === color);

test("分批入库：加一批默认 = 采购数 − 前几批，号接 A；第二批带一张出库单（号尾 A），库存 = 各批合计；撤销只能最后一批；导出按批", async () => {
  const { B, po, url } = await fabricPo("PF2703");
  assert.match((await call("POST", `${url}/batches`)).body.error, /上一批还没入库/);
  let rc = await get(url);
  assert.deepEqual([rc.batch, rc.order.batches.map((x) => x.no), rc.order.received], [0, [""], false]);
  const [a, b] = rc.rows;
  assert.ok(a.ordered > 30 && a.prior === 0 && a.priorSizes === null);
  const firstQty = Math.round((a.ordered - 30) * 100) / 100;
  rc = ok(await call("PUT", url, { date: "2026-11-01", rows: [{ key: a.key, qty: firstQty }] }));
  const no = rc.order.receiptNo;
  assert.equal(rc.order.batches[0].no, `${no}A`, "第一批就是 A，不带尾巴的是主单");

  rc = ok(await call("POST", `${url}/batches`));
  const row = (key) => rc.rows.find((r) => r.key === key);
  assert.deepEqual([rc.batch, rc.order.batches.map((x) => x.no), rc.order.received], [1, [`${no}A`, `${no}B`], false]);
  assert.deepEqual([row(a.key).prior, row(a.key).qty, row(a.key).saved], [firstQty, 30, false], "默认 = 采购数 − 前几批");
  assert.deepEqual([row(b.key).prior, row(b.key).qty], [b.ordered, 0], "收齐了的是 0");
  assert.match((await call("POST", `${url}/batches`)).body.error, /上一批还没入库/);
  assert.equal((await get(`${url}?batch=0`)).rows.find((r) => r.key === a.key).qty, firstQty, "第一批照旧");
  assert.equal((await call("GET", `${url}?batch=5`)).status, 400);

  rc = ok(await call("PUT", url, { batch: 1, date: "2026-11-05", rows: [{ key: a.key, checked: true }] }));
  assert.deepEqual([rc.batch, rc.order.received, rc.order.receivedOn, row(a.key).qty, row(a.key).checked], [1, true, "2026-11-05", 30, true]);
  assert.deepEqual(row(a.key).hist.map(({ k, no, date, qty }) => ({ k, no, date, qty })),
    [{ k: 0, no: `${no}A`, date: "2026-11-01", qty: firstQty }, { k: 1, no: `${no}B`, date: "2026-11-05", qty: 30 }], "明细列出各批");
  assert.deepEqual(row(a.key).hist.map((h) => h.fee), [row(a.key).fee ?? 0, 0], "附加费用：第一批带采购合同的，后面 0");
  // 明细里修正第一批的附加费用：存到第一批，返回的还是第二批
  rc = ok(await call("PUT", url, { batch: 1, feeBatch: 0, rows: [{ key: a.key, fee: 88 }] }));
  assert.deepEqual([rc.batch, row(a.key).hist.map((h) => h.fee), row(a.key).hist[0].qty, row(a.key).qty], [1, [88, 0], firstQty, 30]);
  assert.deepEqual(outsOf(B.style.id, a.color).map((x) => [x.rb, x.date, x.qty]), [[0, "2026-11-01", firstQty], [1, "2026-11-05", 30]], "每批各带一批出库");
  const slips = (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.filter((s) => s.po === po.id);
  const s0 = slips.find((s) => s.rb === 0), s1 = slips.find((s) => s.rb === 1);
  assert.deepEqual([s0.inNo, s1.no, s1.inNo, s1.date, s1.mainNo + "A"], [`${no}A`, `${s1.mainNo}B`, `${no}B`, "2026-11-05", s0.no], "出库单号也是主单号 + A、B");
  assert.deepEqual(s1.rows.map((r) => [r.color, r.qty]), [[a.color, 30]]);
  const it = (await stockOf(po.id)).find((x) => x.color === a.color);
  assertClose(it.inQty, a.ordered, "库存入库数 = 各批合计");
  assert.deepEqual(it.ins.map((x) => [x.no, x.date]), [[`${no}A`, "2026-11-01"], [`${no}B`, "2026-11-05"]]);
  const lr = (await get(`/api/receipts?contractId=${B.contract.id}`)).orders.find((o) => o.id === po.id).receipt;
  assert.deepEqual([lr.no, lr.date, lr.batches.map((x) => [x.no, x.rows])], [no, "2026-11-05", [[`${no}A`, 2], [`${no}B`, 2]]]);
  assertClose(lr.amount, lr.batches[0].amount + lr.batches[1].amount);

  const cell = (sheet, r, c) => sheet.sheets[0].cells.find((x) => x.r === r && x.c === c).v;
  assert.equal(cell(await get(`/api/sheets/receipt?id=${po.id}&batch=1`), 3, 1), `入库单号：${no}B`);
  assert.equal(cell(await get(`/api/sheets/outbound?${new URLSearchParams({ po: po.id, factory: s1.factory, rb: 1 })}`), 3, 1),
    `出库单号：${s1.no}　　入库单号：${no}B`);
  const ledger = (await get(`/api/sheets/receiptLedger?contractId=${B.contract.id}`)).sheets[0].cells;
  assert.equal(ledger.filter((c) => c.c === 1 && c.r > 2 && !/计$/.test(c.v)).length, 3, "入库台账按批列：第一批两种颜色 + 第二批一种");

  assert.match((await call("PUT", url, { batch: 0, clear: true })).body.error, /先撤销后面的批/);
  rc = ok(await call("PUT", url, { clear: true }));
  assert.deepEqual([rc.batch, rc.order.batches.length, rc.order.received], [0, 1, true], "撤销的是第二批，回到第一批");
  assert.deepEqual(outsOf(B.style.id, a.color).map((x) => x.rb), [0], "第二批带的出库一起删");
  assertClose((await stockOf(po.id)).find((x) => x.color === a.color).inQty, firstQty);
  rc = ok(await call("PUT", url, { clear: true }));
  assert.deepEqual([rc.order.received, rc.order.receiptNo, rc.order.batches[0].no], [false, no, ""], "第一批撤销：清成没入库，入库单号留着");
});

test("分批入库按码：第二批每码默认 = 各码采购数 − 前几批；出库展开带那批各码入库（refSizes）；库存按码的带原名、尺码、规格", async () => {
  const B = await season("PF2704", "王芳");
  const z = B.style.materials.find((m) => m.bySize && m.name.includes("主标"));
  const po = ok(await call("POST", `/api/contracts/${B.contract.id}/purchase-orders`, { supplier: z.supplier, poNo: "CFL001", keys: keysOf(z) })).order;
  const url = `/api/purchase-orders/${po.id}/receipt`;
  const [row] = (await get(url)).rows;
  const first = Object.fromEntries(row.ordSizes.map(([s, , q]) => [s, s === "S" ? q - 2 : q]));
  ok(await call("PUT", url, { rows: [{ key: row.key, sizes: first }] }));
  const [r1] = ok(await call("POST", `${url}/batches`)).rows;
  assert.deepEqual(r1.priorSizes.map((x) => x[2]), B.style.sizes.map((s) => first[s]));
  assert.deepEqual(r1.sizes.map((x) => [x[0], x[2]]), B.style.sizes.map((s) => [s, s === "S" ? 2 : 0]), "每码 = 采购数 − 前几批");
  assert.equal(r1.qty, 2);
  ok(await call("PUT", url, { batch: 1, rows: [{ key: row.key, checked: true }] }));

  const slips = (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.filter((s) => s.po === po.id);
  const [z0] = slips.find((s) => s.rb === 0).rows, [z1] = slips.find((s) => s.rb === 1).rows;
  assert.deepEqual(z0.refSizes.map((x) => x[2]), B.style.sizes.map((s) => first[s]), "那批各码入库");
  assert.deepEqual([z1.sizes.map((x) => [x[0], x[2]]), z1.refSizes.find((x) => x[0] === "S")[2]], [[["S", 2]], 2]);
  const s = (await stockOf(po.id)).find((it) => it.size === "S");
  assert.deepEqual([s.name, s.baseName, s.spec], [`${z.name}S`, z.name, ""]);
  assertClose(s.inQty, row.ordSizes.find((x) => x[0] === "S")[2], "两批合计");
  const plain = (await get("/api/stock")).items.find((it) => it.kind === "fabric");
  assert.deepEqual([plain.size, plain.baseName], [null, plain.name], "不按码的 size = null");
});

test("出库展开：每个货号 / 色组一批一条（parts）；匹数、附加费用一批一格存（未保存照旧，货号版本 +1，校验跟货号里一样）", async () => {
  const { B, po, url } = await fabricPo("PF2705");
  ok(await call("PUT", url, {}));
  const slipRow = async () => (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.find((s) => s.po === po.id).rows[0];
  const r = await slipRow();
  const [ref] = r.refs;
  assert.equal(r.kind, "fabric");
  assert.deepEqual(r.parts, [{ ref, artNo: B.style.artNo, colorName: B.style.colors.find((c) => c.idx === ref.colorIdx).name, qty: r.qty, bolts: null, extraFee: null, fee: null, feeNote: "" }]);
  const v = (await styleOf(B.style.id)).version;
  const put = (body) => call("PUT", "/api/stock/outbound", { refs: [ref], ...body });
  ok(await put({ bolts: 7 }));
  ok(await put({ extraFee: "12.5" }));
  let now = await slipRow();
  assert.deepEqual([now.parts[0].bolts, now.parts[0].extraFee, now.checked], [7, 12.5, false]);
  assert.equal((await styleOf(B.style.id)).version, v + 2);
  assert.match((await put({ extraFee: -1 })).body.error, /附加费用不能为负数/);
  assert.equal((await put({ bolts: "abc" })).status, 400);
  assert.equal((await call("PUT", "/api/stock/outbound", { refs: [ref, ref], bolts: 1 })).status, 400, "匹数只改一批");
  ok(await put({ extraFee: null }));
  ok(await call("PUT", url, { date: "2026-11-03" })); // 入库再存：照入库带的出库重算，匹数留着
  now = await slipRow();
  assert.deepEqual([now.parts[0].bolts, now.parts[0].extraFee, now.qty], [7, null, r.qty]);
});

test("货号存一下：第二批带的出库还认得是第二批（rb 跟着存），校正过的再存入库也不会又带一份", async () => {
  const { B, url } = await fabricPo("PF2706");
  const [a] = (await get(url)).rows;
  const q0 = Math.round((a.ordered - 10) * 100) / 100;
  ok(await call("PUT", url, { rows: [{ key: a.key, qty: q0 }] }));
  ok(await call("POST", `${url}/batches`));
  ok(await call("PUT", url, { batch: 1 }));
  const out1 = outsOf(B.style.id, a.color).find((x) => x.rb === 1);
  ok(await call("PUT", "/api/stock/outbound", { refs: [{ materialId: out1.materialId, colorIdx: out1.colorIdx, batch: out1.batch }], checked: true }));
  const doc = await styleOf(B.style.id);
  ok(await call("PUT", `/api/styles/${B.style.id}`, { doc, version: doc.version }));
  ok(await call("PUT", url, { batch: 1, date: "2026-11-06" }));
  ok(await call("PUT", url, { batch: 0, date: "2026-11-02" }));
  assert.deepEqual(outsOf(B.style.id, a.color).map((x) => [x.rb, x.checked, x.qty]), [[0, false, q0], [1, true, 10]]);
});

test("老数据（出库是手填的）：第一批入库不再带出库，后来加的批照样带（号尾 A），手填的那批不动", async () => {
  const { B, url } = await fabricPo("PF2709");
  let doc = (await get(`/api/styles/${B.style.id}`)).style;
  const g0 = doc.materials.find((m) => m.kind === "fabric");
  g0.lines[0].batches = [{ date: "2026-10-01", bolts: 3, picked: 50, extraFee: null }];
  ok(await call("PUT", `/api/styles/${B.style.id}`, { doc, version: doc.version }));
  const color = g0.lines[0].color;
  let rc = await get(url);
  const a = rc.rows.find((r) => r.color === color);
  ok(await call("PUT", url, { date: "2026-11-01", rows: [{ key: a.key, qty: 40, checked: true }] }));
  assert.deepEqual(outsOf(B.style.id, color).map((x) => [x.rb || 0, x.qty, !!x.checked]).filter((x) => x[1] !== 50), [], "第一批不带");
  rc = ok(await call("POST", `${url}/batches`));
  ok(await call("PUT", url, { batch: 1, date: "2026-11-05", rows: [{ key: a.key, qty: 7, checked: true }] }));
  doc = (await get(`/api/styles/${B.style.id}`)).style;
  const line = doc.materials.find((m) => m.id === g0.id).lines[0];
  assert.deepEqual(line.batches.map((b) => [b.picked, !!b.auto, b.rb || 0]).slice(0, 1), [[50, false, 0]], "手填的不动");
  assert.ok(line.batches.some((b) => b.auto && b.rb === 1 && b.picked > 0), "第二批带了出库");
  const slips = (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips;
  assert.ok(slips.some((s) => s.rb === 1 && /B$/.test(s.no)), "第二批出库单号尾 B");
});

test("采购合同里已经没有的入库行自动清掉：入库、库存跟着没了，留下的行不动", async () => {
  const Z = await season("PF2799", "王芳");
  const [fz] = Z.style.materials.filter((m) => m.kind === "fabric");
  const po = ok(await call("POST", `/api/contracts/${Z.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML001", keys: keysOf(fz) })).order;
  ok(await call("PUT", `/api/purchase-orders/${po.id}/receipt`, {}));
  const before = (await stockOf(po.id)).map((it) => it.color).sort();
  assert.equal(before.length, 2);
  const [gone] = keysOf(fz);
  ok(await call("PUT", `/api/purchase-orders/${po.id}`, { drop: [gone] }));
  const rc = await get(`/api/purchase-orders/${po.id}/receipt`);
  assert.ok(rc.rows.every((r) => !r.orphan), "没有「采购合同里已没有」的行");
  assert.equal(rc.rows.length, 1);
  const after = (await stockOf(po.id)).map((it) => it.color);
  assert.deepEqual(after, [rc.rows[0].color]);
});

test("自动保存改了颜色（改到一半）不删入库；点保存（prune）才清，清了入库、库存跟着没", async () => {
  const Z = await season("PF2798", "王芳");
  const [fz] = Z.style.materials.filter((m) => m.kind === "fabric");
  const po = ok(await call("POST", `/api/contracts/${Z.contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML001", keys: keysOf(fz) })).order;
  ok(await call("PUT", `/api/purchase-orders/${po.id}/receipt`, {}));
  const saved = async () => (await get(`/api/purchase-orders/${po.id}/receipt`)).rows.filter((r) => r.saved).length;
  assert.equal(await saved(), 2);
  const doc = await styleOf(Z.style.id);
  const color = doc.materials.find((m) => m.id === fz.id).lines[0].color;
  doc.materials.find((m) => m.id === fz.id).lines[0].color = "";
  const v1 = ok(await call("PUT", `/api/styles/${Z.style.id}`, { doc, version: doc.version })).style;
  assert.equal(await saved(), 2, "自动保存、打开入库页都不删");
  v1.materials.find((m) => m.id === fz.id).lines[0].color = color;
  ok(await call("PUT", `/api/styles/${Z.style.id}`, { doc: v1, version: v1.version }));
  assert.equal((await stockOf(po.id)).length, 2, "改回来入库、库存都在");
  const v2 = await styleOf(Z.style.id);
  v2.materials.find((m) => m.id === fz.id).lines[0].color = "改了的颜色";
  ok(await call("PUT", `/api/styles/${Z.style.id}`, { doc: v2, version: v2.version }));
  assert.equal(ok(await call("POST", `/api/styles/${Z.style.id}/prune`)).n, 1);
  assert.equal((await stockOf(po.id)).length, 1);
});

test("门幅、克重随用随存：用过的进下拉，同名面料记最近一次的门幅、克重", async () => {
  const { suggest } = await get("/api/lookups");
  assert.ok(suggest.width.includes(String(f0.width)) && suggest.gsm.includes(String(f0.gsm)));
  assert.deepEqual(suggest.fabricSpec[f0.name], [f0.width, f0.gsm]);
});

test("入库单导出只带点过「保存」的行", async () => {
  const rc = await get(`/api/purchase-orders/${ml001.id}/receipt`);
  const [first, ...rest] = rc.rows;
  ok(await call("PUT", `/api/purchase-orders/${ml001.id}/receipt`, { rows: [{ key: first.key, checked: true }, ...rest.map((r) => ({ key: r.key, checked: false }))] }));
  const cells = (await get(`/api/sheets/receipt?id=${ml001.id}`)).sheets[0].cells.map((c) => c.v);
  const has = (color) => cells.some((v) => String(v).includes(color));
  assert.ok(has(first.color));
  for (const r of rest) if (r.color !== first.color) assert.ok(!has(r.color), `${r.color} 没保存不导出`);
});

test("导出整个订单可以只要几个货号：styles 逗号隔开；采购合同只带用到这些货号的", async () => {
  const styles = (await get(`/api/contracts/${S.contract.id}`)).styles;
  assert.ok(styles.length >= 2);
  const pv = (q) => call("GET", `/api/sheets/contract?id=${S.contract.id}&${q}`);
  const one = ok(await pv(`types=fabric,order,mark&styles=${styles[0].id}`)).sheets.map((s) => s.name);
  assert.ok(one.length === 3 && one.every((n) => n.startsWith(`${styles[0].artNo}-`)));
  assert.match((await pv("types=master&styles=nope")).body.error, /没有勾要导出的货号/);
});

test("同料同色同货号、单价不同：入库分两行各写各的单价；以前合成一行存的（加权平均价）自动按订料数分到两行，不成孤行", async () => {
  const P = await season("PJ2788", "王芳");
  const doc = P.style;
  const m = doc.materials.find((x) => x.kind === "fabric" && x.lines.length > 1);
  m.lines[0].price = 40; m.lines[1].price = 40.5; m.lines[1].color = m.lines[0].color;
  const st = ok(await call("PUT", `/api/styles/${doc.id}`, { doc, version: doc.version })).style;
  const po = ok(await call("POST", `/api/contracts/${P.contract.id}/purchase-orders`, { supplier: m.supplier, poNo: "PP001", keys: keysOf(m) })).order;
  let rc = await get(`/api/purchase-orders/${po.id}/receipt`);
  const rows = rc.rows.filter((r) => r.name === m.name);
  assert.deepEqual(rows.map((r) => r.price).sort(), [40, 40.5], "单价不同分两行");
  // 老数据：两行合成一行存的，单价是加权平均
  const total = rows.reduce((n, r) => n + r.ordered, 0);
  const avg = rows.reduce((n, r) => n + r.ordered * r.price, 0) / total;
  const x = rows[0];
  t.repos.purchaseOrders.setReceipts(po.id, [{ date: "2026-11-01", rows: [{ kind: x.kind, name: x.name, color: x.color, unit: x.unit, styleId: st.id, artNo: x.artNo,
    gsm: x.gsm, factory: x.factory, salesperson: "", price: avg, qty: total, checked: true, sizes: null, fee: 300 }] }], "R1");
  rc = await get(`/api/purchase-orders/${po.id}/receipt`);
  const got = rc.rows.filter((r) => r.name === m.name);
  assert.equal(got.length, 2);
  assert.ok(got.every((r) => r.checked && !r.orphan), "两行都算入过库，没有孤行");
  assertClose(got.reduce((n, r) => n + r.qty, 0), total, "数量加起来不变");
  assert.deepEqual(got.map((r) => r.hist[0].fee).sort(), [0, 300], "附加费用只记一行");
});

test("退库在采购出库：工厂退回仓库，号 = 退 + 合同的号 + -n；库存 = 入库 − 出库 + 退库，应付供应商、货号实发和成本不减；不能超过这个工厂收到的；能改能删；入库那边没有退库", async () => {
  const { B, po, url } = await fabricPo("PF2790");
  ok(await call("PUT", url, { date: "2026-11-01" }));
  assert.equal((await call("POST", `${url}/batches`, { ret: true })).body.batch, 1, "入库这边加的只是普通的一批");
  ok(await call("PUT", url, { batch: 1, clear: true }));
  const slipsOf = async () => (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.filter((s) => s.po === po.id);
  const s = (await slipsOf()).find((y) => !y.ret);
  const x = s.rows[0];
  const stock = async () => (await stockOf(po.id)).find((it) => it.name === x.name && it.color === x.color);
  assertClose((await stock()).qty, 0, "入库全带出库了");
  const add = (body) => call("POST", "/api/stock/outbound/returns", { refs: x.refs, factory: s.factory, contractId: B.contract.id, ...body });
  assert.match((await add({ qty: x.qty + 1 })).body.error, /只收到 .*退库不能超过这个数/);
  assert.match((await add({ qty: 1, factory: "别的厂" })).body.error, /只收到 0 /);
  assert.equal((await add({ qty: -1 })).status, 400, "不收负数");
  // 退库只回库存、不减结算：应付供应商（在入库导出里，照入库算）、货号的实发和成本都不变；再发出去也不重复算
  const settle = async () => {
    const c = computeStyle(await styleOf(B.style.id));
    const sheets = (await get(`/api/sheets/receiptLedger?contractId=${B.contract.id}`)).sheets;
    const money = (sh, col) => sh.cells.filter((y) => y.c === col && y.r > 2 && typeof y.v === "number" && !/_(sub|sum)$/.test(y.s)).reduce((n, y) => n + y.v, 0);
    assert.equal(sheets[1].name, "应付供应商");
    assertClose(money(sheets[1], 11), money(sheets[0], 10), "应付 = 入库采购金额");
    return [...c.materials.flatMap((m) => m.lines.map((l) => l.picked)), c.costing.bagCost, c.costing.boxCost, money(sheets[1], 11)];
  };
  const before0 = await settle();
  const settleIs = async (why) => (await settle()).forEach((v, k) => assertClose(v, before0[k], why));
  let r = ok(await add({ qty: 5, date: "2026-11-03" }));
  let ret = r.slips.find((y) => y.ret && y.po === po.id);
  assert.deepEqual([ret.no, ret.factory, ret.date, ret.rows[0].qty, ret.rows[0].key], [`退${s.mainNo.slice(1)}-1`, s.factory, "2026-11-03", 5, x.key]);
  assert.equal((await call("GET", `/api/stock/outbound/export?${new URLSearchParams({ no: ret.no })}`)).status, 200, "退库单能导出");
  await settleIs("退 5 没再发出");
  let it = await stock();
  assertClose(it.outQty, x.qty - 5, "退库在出库里减");
  assert.deepEqual([it.qty, it.outs.filter((y) => y.ret).map((y) => [y.no, y.factory, y.qty])], [5, [[ret.no, s.factory, -5]]], "出库明细里是负的一条");
  const retBatches = async () => (await styleOf(B.style.id)).materials.flatMap((m) => m.lines).flatMap((l) => l.batches).filter((b) => b.ret);
  assertClose((await retBatches()).reduce((t, b) => t + b.picked, 0), -5, "货号里记成负的出库");
  const doc = await styleOf(B.style.id);
  ok(await call("PUT", `/api/styles/${B.style.id}`, { doc, version: doc.version }));
  assert.deepEqual((await retBatches()).map((b) => b.no), [ret.no], "货号存一下退库还在");
  ok(await call("PUT", url, { date: "2026-11-02" })); // 入库再存：退库不动
  assert.equal((await stock()).qty, 5);
  // 退回来的再发给别的厂：出库到乙厂，号 -2
  r = ok(await call("POST", "/api/stock/outbound/batches", { refs: x.refs, qty: 5, factory: "乙厂", date: "2026-11-04", contractId: B.contract.id }));
  assertClose((await stock()).qty, 0);
  await settleIs("退 5 再发乙厂 5");
  // 再退一次：两次加起来不能超过这个工厂收到的
  assert.match((await add({ qty: x.qty - 4 })).body.error, /退库不能超过这个数/);
  r = ok(await add({ qty: 2 }));
  assert.deepEqual(r.slips.filter((y) => y.ret && y.po === po.id).map((y) => y.no).sort(), [ret.no, `退${s.mainNo.slice(1)}-2`]);
  // 改：号不变；改少了库存不够（已经又发出去了）就拦
  assert.match((await call("PUT", "/api/stock/outbound/returns", { no: ret.no, refs: ret.rows[0].refs, qty: 1, factory: s.factory, contractId: B.contract.id })).body.error, /退回来的已经又出库了/);
  r = ok(await call("PUT", "/api/stock/outbound/returns", { no: ret.no, refs: ret.rows[0].refs, qty: 6, factory: s.factory, date: "2026-11-05", contractId: B.contract.id }));
  ret = r.slips.find((y) => y.no === ret.no);
  assert.deepEqual([ret.rows[0].qty, ret.date], [6, "2026-11-05"]);
  assertClose((await stock()).qty, 3);
  await settleIs("退两次共 8，再发 5，改过退库");
  ok(await call("DELETE", "/api/stock/outbound/returns", { no: `退${s.mainNo.slice(1)}-2`, contractId: B.contract.id }));
  assertClose((await stock()).qty, 1);
  assert.match((await call("DELETE", "/api/stock/outbound/returns", { no: ret.no })).body.error, /退回来的已经又出库了/, "删了库存变负");
  // 乙厂退 2（号接着排 -2）：再撤销发乙厂那张，乙厂收到的就比退的少，要拦；撤了退库才能撤
  r = ok(await add({ qty: 2, factory: "乙厂" }));
  const yiRet = r.slips.find((y) => y.ret && y.po === po.id && y.factory === "乙厂");
  assert.equal(yiRet.no, `退${s.mainNo.slice(1)}-2`);
  const yi = r.slips.find((y) => !y.ret && y.man && y.po === po.id && y.factory === "乙厂");
  const undoYi = () => call("DELETE", "/api/stock/outbound/batches", { refs: yi.rows.flatMap((y) => y.refs), contractId: B.contract.id });
  assert.match((await undoYi()).body.error, /收到的比退回来的少，先撤销退库 退.*-2/);
  // 台账带退库，数是负的；按工厂筛只剩这个工厂的
  assert.ok(t.services.stock.outboundLedger(B.contract.id).some((y) => y.qty < 0));
  // 汇总页的导出 = 只要这张合同；入库的导出也跟着筛选走
  const led = async (kind, q) => (await call("GET", `/api/sheets/${kind}?${new URLSearchParams({ contractId: B.contract.id, ...q })}`));
  for (const kind of ["receiptLedger", "outboundLedger"]) {
    const nos = (await led(kind, { po: po.id })).body.sheets[0].cells.filter((y) => y.c === 2 && y.r > 2).map((y) => y.v).filter(Boolean);
    assert.ok(nos.length && nos.every((v) => v === po.poNo), `${kind} 只有这张合同的`);
    assert.equal((await led(kind, { po: "没有这张" })).status, 409);
    assert.equal((await led(kind, { supplier: "没有这家" })).status, 409);
  }
  assert.deepEqual(t.services.stock.outboundLedger("别的季节", { po: po.id }), t.services.stock.outboundLedger(B.contract.id, { po: po.id }), "从别的季节打开这张合同，导出一样");
  assert.equal((await led("receiptLedger", { kw: po.poNo.toLowerCase(), supplier: po.supplier })).status, 200);
  for (const q of [{ kw: "没有这个" }, { sp: "没有这人" }, { status: "none" }]) assert.equal((await led("receiptLedger", q)).status, 409);
  assert.ok(t.services.stock.outboundLedger(B.contract.id, { factory: "乙厂" }).every((y) => y.factory === "乙厂"));
  ok(await call("DELETE", "/api/stock/outbound/returns", { no: yiRet.no, contractId: B.contract.id }));
  ok(await undoYi());
  // 出库单不带退库
  assert.ok(!(await slipsOf()).some((y) => !y.ret && y.rows.some((z) => z.qty < 0)));
});

test("按码的退库：要按码填；哪一码退的超过这个工厂这一码收到的就拦", async () => {
  const slip = (await get(`/api/stock/outbound?contractId=${S.contract.id}`)).slips.find((x) => !x.ret && x.po === cfl.id && !x.man && x.rows.some((r) => r.name === zip.name));
  const row = slip.rows.find((r) => r.name === zip.name);
  const [size, , got] = row.sizes[0];
  const add = (body) => call("POST", "/api/stock/outbound/returns", { refs: row.refs, factory: slip.factory, contractId: S.contract.id, ...body });
  assert.match((await add({ qty: 1 })).body.error, /按码填退库数/);
  assert.match((await add({ sizes: { [size]: got + 1 } })).body.error, new RegExp(`${size} 只收到`));
  const before = (await stockOf(cfl.id)).find((it) => it.baseName === zip.name && it.size === size).qty;
  const r = ok(await add({ sizes: { [size]: 1 } }));
  const ret = r.slips.find((x) => x.ret && x.po === cfl.id);
  assert.deepEqual(ret.rows[0].sizes.filter((x) => x[2]).map((x) => [x[0], x[2]]), [[size, 1]]);
  assertClose((await stockOf(cfl.id)).find((it) => it.baseName === zip.name && it.size === size).qty, before + 1);
  // 「＋ 出库」默认填的就是现在的库存：出库单的行带着各码库存
  const back = (await get(`/api/stock/outbound?contractId=${S.contract.id}`)).slips.find((x) => x.key === slip.key).rows.find((r) => r.name === zip.name);
  assertClose(back.leftSizes.find((x) => x[0] === size)[2], before + 1);
  // 退回来的这一码又全发出去了：再删退库这一码就变负，要拦（别的码有库存也不行）
  const out = ok(await call("POST", "/api/stock/outbound/batches", { refs: row.refs, sizes: { [size]: before + 1 }, contractId: S.contract.id }));
  assert.match((await call("DELETE", "/api/stock/outbound/returns", { no: ret.no, contractId: S.contract.id })).body.error, /退回来的已经又出库了/);
  const man = out.slips.find((x) => x.man && !x.ret && x.po === cfl.id && x.rows.some((y) => y.name === zip.name));
  ok(await call("DELETE", "/api/stock/outbound/batches", { refs: man.rows.find((y) => y.name === zip.name).refs, contractId: S.contract.id }));
});

test("一张退库单退几种料：一个号、各种料一行；每种各算不能超过收到的，超了整张不存", async () => {
  const slips = async () => (await get(`/api/stock/outbound?contractId=${S.contract.id}`)).slips;
  const slip = (await slips()).find((x) => !x.ret && !x.man && x.rows.length > 1 && x.rows.every((r) => r.qty >= 1 && r.refs.every((f) => f.tag.split(":")[2] === "0")));
  assert.ok(slip, "有一张几种料的出库单");
  const [a, b] = slip.rows;
  const one = (r, q) => ({ refs: r.refs, ...(r.sizes ? { sizes: { [r.sizes.find((y) => y[2] >= q)[0]]: q } } : { qty: q }) });
  const post = (items) => call("POST", "/api/stock/outbound/returns", { items, factory: slip.factory, contractId: S.contract.id });
  const before = (await slips()).filter((x) => x.ret && x.po === slip.po).length;
  assert.match((await post([one(a, 1), { refs: b.refs, ...(b.sizes ? { sizes: { [b.sizes[0][0]]: b.sizes[0][2] + 1 } } : { qty: b.qty + 1 }) }])).body.error, /退库不能超过这个数/);
  assert.equal((await slips()).filter((x) => x.ret && x.po === slip.po).length, before, "超了整张不存");
  const r = ok(await post([one(a, 1), one(b, 1)]));
  const rets = r.slips.filter((x) => x.ret && x.po === slip.po);
  assert.equal(rets.length, before + 1, "只多一张");
  const ret = rets.find((x) => x.rows.length === 2);
  assert.match(ret.no, new RegExp(`^退${slip.mainNo.slice(1)}-\\d+$`));
  assert.deepEqual(ret.rows.map((x) => x.qty), [1, 1]);
  // 改（带 no）：号不变，只留第一种
  const r2 = ok(await call("PUT", "/api/stock/outbound/returns", { no: ret.no, items: [one(a, 1)], factory: slip.factory, date: "2026-11-05", contractId: S.contract.id }));
  const ret2 = r2.slips.find((x) => x.no === ret.no);
  assert.deepEqual([ret2.rows.length, ret2.rows[0].key, ret2.date], [1, a.key, "2026-11-05"]);
  ok(await call("DELETE", "/api/stock/outbound/returns", { no: ret.no, contractId: S.contract.id }));
});

/** 冲用的：一张面料合同入了库，行 a；看库存、这行的成本数、采购入库导出 */
async function backPo(contractNo) {
  const { B, po, url } = await fabricPo(contractNo);
  const a = ok(await call("PUT", url, { date: "2026-11-01" })).rows[0];
  const lines = async () => (await styleOf(B.style.id)).materials.flatMap((m) => m.lines.map((l) => ({ ...l, kind: m.kind }))).filter((l) => l.kind === "fabric" && l.color === a.color && l.poId);
  return {
    B, po, url, a, lines,
    stock: async () => (await stockOf(po.id)).find((x) => x.name === a.name && x.color === a.color),
    // 货号里这种料的实发数（成本 = 它 × 单价）
    cost: async () => { const d = await styleOf(B.style.id), c = computeStyle(d); return d.materials.flatMap((m, i) => m.lines.map((l, j) => (l.poId && l.color === a.color && m.kind === "fabric" ? c.materials[i].lines[j].picked : 0))).reduce((n, v) => n + v, 0); },
    back: (qty, more) => call("POST", `${url}/backs`, { date: "2026-11-05", items: [{ key: a.key, qty }], ...more }),
    slips: async () => (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.filter((s) => s.po === po.id),
    sheets: async () => (await get(`/api/sheets/receiptLedger?contractId=${B.contract.id}`)).sheets,
  };
}

test("冲（退回供应商）：出库还没保存的自动少带；库存、应付、成本都减；入库台账红字负数、最后合计；冲单能导出；能改能撤销", async () => {
  const { B, po, url, a, stock, cost, back, slips, sheets } = await backPo("PF2795");
  const amountOf = async () => (await get(`/api/receipts?contractId=${B.contract.id}`)).orders.find((o) => o.id === po.id).receipt.amount;
  const amount0 = await amountOf();
  assertClose(await cost(), a.qty);
  assert.match((await back(a.qty + 1)).body.error, /只入库 .*冲不能超过这个数/);
  for (const [body, re] of [[{ items: [] }, /请填冲的数量/], [{ items: [{ key: "没有", qty: 1 }] }, /刷新/], [{ date: "2999-01-01" }, /不能晚于今天/]]) assert.match((await back(1, body)).body.error, re);
  assert.equal((await back(-1)).status, 400, "不收负数");

  const r = ok(await back(20));
  const no = r.back;
  assert.match(no, /^冲PF2795ML001-1$/);
  assert.deepEqual(r.order.backs.map((b) => [b.no, b.date]), [[no, "2026-11-05"]]);
  const row = r.rows.find((x) => x.key === a.key);
  assert.deepEqual(row.hist.map((h) => [h.no, h.qty]), [[r.order.batches[0].no, a.qty], [no, -20]], "入库明细里是负的一条");
  assertClose(row.got.qty, a.qty - 20);
  let it = await stock();
  assertClose(it.inQty, a.qty - 20, "入库减掉冲的");
  assertClose(it.price, a.price, "库存单价不变");
  assertClose(it.outQty, a.qty - 20, "没保存的出库自动少带");
  assertClose(it.qty, 0);
  assert.deepEqual(it.ins.filter((x) => x.back).map((x) => [x.no, x.qty]), [[no, -20]]);
  assertClose(await cost(), a.qty - 20, "成本跟着减");
  assertClose(await amountOf(), amount0 - Math.round(20 * a.price * 100) / 100, "入库金额减");

  const [led, pay] = await sheets();
  const minus = led.cells.filter((c) => c.c === 7 && c.v < 0);
  assert.deepEqual([minus.length, minus[0].v, minus[0].s], [1, -20, "l_dec_red"]);
  assert.equal(led.cells.find((c) => c.r === minus[0].r && c.c === 11).v || "", "", "冲不写服装工厂");
  const last = Math.max(...led.cells.map((c) => c.r)), at = (sh, rr, c) => sh.cells.find((x) => x.r === rr && x.c === c);
  assert.equal(at(led, last, 1).v, "合计");
  assertClose(at(led, last, 10).v, await amountOf(), "合计 = 入库 − 冲");
  assert.equal(at(led, last, 10).s, "l_dec_sum");
  const p = pay.cells.find((c) => c.v === "冲" && c.s === "l_cell_red");
  assertClose(at(pay, p.r, 11).v, -Math.round(20 * a.price * 100) / 100);
  assertClose(at(pay, Math.max(...pay.cells.map((c) => c.r)), 11).v, await amountOf(), "应付减掉冲");
  const slip = (await get(`/api/sheets/receipt?${new URLSearchParams({ id: po.id, back: no })}`)).sheets[0];
  assert.deepEqual([at(slip, 1, 1).v, at(slip, 2, 2).v, at(slip, 3, 1).v], ["冲单", po.supplier, `冲单号：${no}`]);
  assert.equal((await call("GET", `${url}/export?${new URLSearchParams({ back: no })}`)).status, 200);
  assert.equal((await call("GET", `${url}/export?back=x`)).status, 404);

  // 冲了的再入库默认补上；补来的成本回来
  const b2 = ok(await call("POST", `${url}/batches`)).rows.find((x) => x.key === a.key);
  assertClose(b2.qty, 20, "第二批默认 = 冲掉的");
  ok(await call("PUT", url, { batch: 1, date: "2026-11-08", rows: [{ key: a.key, checked: true }] }));
  assertClose(await cost(), a.qty);
  const outs = (await slips()).flatMap((s) => s.rows.filter((x) => x.color === a.color).map((x) => [s.batch, x.qty]));
  assertClose(outs.reduce((n, [, q]) => n + q, 0), a.qty);
  assert.deepEqual(outs.map(([, q]) => q).sort((x, y) => x - y)[0], 20, "补来的 20 单独一批出库，前面那批还是少 20");
  ok(await call("PUT", url, { clear: true })); // 补来的那批能撤销，第一批要先撤销冲
  assert.match((await call("PUT", url, { clear: true })).body.error, /先撤销冲 冲PF2795ML001-1/);

  // 改：号不变；撤销：都回来
  const e = ok(await call("PUT", `${url}/backs`, { no, date: "2026-11-06", items: [{ key: a.key, qty: a.qty }] }));
  assert.deepEqual([e.back, e.order.backs.length], [no, 1]);
  assertClose(await cost(), 0, "全冲掉，成本是 0");
  assert.ok(!(await slips()).some((s) => s.rows.some((x) => x.color === a.color)), "没东西可出");
  const doc = await styleOf(B.style.id);
  ok(await call("PUT", `/api/styles/${B.style.id}`, { doc, version: doc.version }));
  assertClose(await cost(), 0, "货号存一下不变");
  assert.equal((await call("DELETE", `${url}/backs`, { no: "没有" })).status, 404);
  ok(await call("DELETE", `${url}/backs`, { no }));
  it = await stock();
  assert.deepEqual([it.qty, it.ins.length], [0, 1]);
  assertClose(it.outQty, a.qty);
  assertClose(await cost(), a.qty);
});

test("冲：已经发给工厂的先退库再冲；冲了以后退库、出库改到库存不够就拦；退库不减成本、冲才减", async () => {
  const { B, url, a, stock, cost, back, slips, lines } = await backPo("PF2796");
  const s = (await slips())[0], x = s.rows.find((y) => y.color === a.color);
  ok(await call("PUT", "/api/stock/outbound", { refs: x.refs, checked: true, contractId: B.contract.id }));
  assert.match((await back(20)).body.error, /库存只剩 0 公斤，冲不能超过库存，已经发给工厂的先退库再冲/);
  const ret = (qty, date = "2026-11-04") => call("POST", "/api/stock/outbound/returns", { refs: x.refs, factory: s.factory, qty, date, contractId: B.contract.id });
  const no = ok(await ret(30)).slips.find((y) => y.ret).no;
  assertClose(await cost(), a.qty, "退库不减成本");
  ok(await back(20));
  assertClose((await stock()).qty, 10);
  assertClose(await cost(), a.qty - 20, "冲的减");
  assertClose((await lines()).flatMap((l) => l.batches).reduce((n, b) => n + (b.cut || 0), 0), 20);
  assert.match((await call("DELETE", "/api/stock/outbound/returns", { no, contractId: B.contract.id })).body.error, /冲掉了/);
  // 退库改少到刚好够冲的：可以；再少不行
  const edit = (qty) => call("PUT", "/api/stock/outbound/returns", { no, refs: x.refs, factory: s.factory, qty, date: "2026-11-04", contractId: B.contract.id });
  assert.equal((await edit(19)).status, 400);
  ok(await edit(20));
  assertClose(await cost(), a.qty - 20, "改过退库，冲掉的还记着");
  assert.match((await call("PUT", url, { rows: [{ key: a.key, qty: a.qty - 1, checked: true }] })).body.error, /入库改少不能超过库存/);
  // 冲以后才退的跟冲没关系（还没保存的出库也不许变回去）：不减成本
  ok(await ret(5, "2026-11-09"));
  assertClose(await cost(), a.qty - 20);
  assertClose((await stock()).qty, 5);
});

test("工厂退库以后「＋ 出库」给供应商自己：记成冲，入库、应付、成本都减；出库工厂不能改成供应商；入库导出里有出入库明细", async () => {
  const { B, po, a, stock, cost, slips, sheets } = await backPo("PF2788");
  const amountOf = async () => (await get(`/api/receipts?contractId=${B.contract.id}`)).orders.find((o) => o.id === po.id).receipt.amount;
  const amount0 = await amountOf(), s = (await slips())[0], x = s.rows.find((y) => y.color === a.color);
  const out = (factory, qty) => call("POST", "/api/stock/outbound/batches", { items: [{ refs: x.refs, qty }], factory, date: "2026-11-05", contractId: B.contract.id });
  ok(await call("PUT", "/api/stock/outbound", { refs: x.refs, checked: true, contractId: B.contract.id }));
  ok(await call("POST", "/api/stock/outbound/returns", { refs: x.refs, factory: s.factory, qty: 30, date: "2026-11-05", contractId: B.contract.id }));
  assert.match((await out(po.supplier, 31)).body.error, /库存只剩 30/);
  const r = ok(await out(` ${po.supplier} `, 20));
  assert.equal(r.back, "冲PF2788ML001-1");
  assert.ok(!r.slips.some((y) => !y.ret && y.factory === po.supplier), "不另开出库单");
  let it = await stock();
  assertClose(it.inQty, a.qty - 20, "实际入库减了");
  assertClose(it.qty, 10);
  assertClose(await amountOf(), amount0 - Math.round(20 * a.price * 100) / 100, "应付减了");
  assertClose(await cost(), a.qty - 20);

  const all = await sheets(), flow = all[2], at = (rr, c) => (flow.cells.find((y) => y.r === rr && y.c === c) || {}).v;
  assert.deepEqual(all.map((y) => y.name), ["采购入库", "应付供应商", "出入库明细"]);
  const rows = [...new Set(flow.cells.map((c) => c.r))].filter((rr) => rr > 2 && at(rr, 7) === a.color).map((rr) => [at(rr, 2) || "小计", at(rr, 8), at(rr, 9), at(rr, 13)]);
  assert.deepEqual(rows.map((y) => y[0]), ["入库", "出库", "退库", "冲（退供应商）", "小计"], JSON.stringify(rows));
  assert.deepEqual(rows.slice(2, 4).map((y) => y.slice(1)), [[null, -30, s.factory], [-20, null, po.supplier]]);
  const payOf = (g) => { const v = (rr, c) => (g.cells.find((y) => y.r === rr && y.c === c) || {}).v; return [...new Set(g.cells.map((c) => c.r))].filter((rr) => v(rr, 7) === a.color).map((rr) => [v(rr, 2), v(rr, 8)]); };
  const ledFactory = (g) => { const v = (rr, c) => (g.cells.find((y) => y.r === rr && y.c === c) || {}).v; return [...new Set(g.cells.map((c) => c.r))].filter((rr) => v(rr, 6) === a.color && v(rr, 2)).map((rr) => v(rr, 11) || ""); };
  assert.deepEqual(ledFactory(all[0]), [`${s.factory}、仓库`, ""], "采购入库：服装工厂写实际发到的，冲的不写");
  assert.deepEqual(payOf(all[1]), [[s.factory, a.qty - 30], ["仓库", 10], ["冲", 20], ["冲", -20]], "应付：退库的不再算在原来的工厂");
  assertClose(rows[4][1], a.qty - 20, "小计 = 实际入库");
  assertClose(rows[4][2], a.qty - 30);
  const last = Math.max(...flow.cells.map((c) => c.r));
  assertClose(at(last, 12), await amountOf(), "合计 = 应付");

  // 出给别的工厂照旧是出库；改成供应商的拦住
  const other = ok(await out("别的工厂", 10)).slips.find((y) => y.factory === "别的工厂");
  assert.ok(other);
  const paid = (await sheets())[1];
  assert.deepEqual(ledFactory((await sheets())[0]), [`${s.factory}、别的工厂`, ""], "采购入库：改发的工厂也写上");
  assert.ok(payOf(paid).some(([f, q]) => f === "别的工厂" && q === 10), "应付：改发给别的工厂的算那个工厂");
  assertClose(paid.cells.find((c) => c.r === Math.max(...paid.cells.map((y) => y.r)) && c.c === 11).v, await amountOf(), "合计不变");
  assert.match((await call("PUT", "/api/stock/outbound/factory", { refs: other.rows[0].refs, factory: po.supplier, contractId: B.contract.id })).body.error, /是供应商，不能改成出库工厂/);
  it = await stock();
  assertClose(it.qty, 0);
});

test("冲：先冲仓库里没发过的，后来工厂再退库，成本不跟着多减", async () => {
  const { B, a, stock, cost, back, slips } = await backPo("PF2797");
  const s = (await slips())[0], x = s.rows.find((y) => y.color === a.color);
  ok(await call("PUT", "/api/stock/outbound", { refs: x.refs, qty: a.qty - 20, checked: true, contractId: B.contract.id }));
  ok(await back(20));
  assertClose(await cost(), a.qty - 20);
  ok(await call("POST", "/api/stock/outbound/returns", { refs: x.refs, factory: s.factory, qty: 10, date: "2026-11-06", contractId: B.contract.id }));
  assertClose((await stock()).qty, 10);
  assertClose(await cost(), a.qty - 20);
  // 退回来的又发出去：还是这么多料，成本不变
  ok(await call("POST", "/api/stock/outbound/batches", { refs: x.refs, factory: s.factory, qty: 10, date: "2026-11-07", contractId: B.contract.id }));
  assertClose((await stock()).qty, 0);
  assertClose(await cost(), a.qty - 20);
});

test("冲：出库还没保存就退库，再冲过的也不变回去", async () => {
  const { B, a, stock, cost, back, slips } = await backPo("PF27A1");
  ok(await back(20));
  const s = (await slips())[0], x = s.rows.find((y) => y.color === a.color);
  ok(await call("POST", "/api/stock/outbound/returns", { refs: x.refs, factory: s.factory, qty: 10, date: "2026-11-06", contractId: B.contract.id }));
  assertClose((await stock()).qty, 10);
  assertClose((await stock()).outQty, a.qty - 30);
  assertClose(await cost(), a.qty - 20);
});

test("冲跟着入库走：改了单价，台账、应付、入库金额、库存单价都按新价；入库不能改得比冲的少；点了修改没再存，冲先不算", async () => {
  const { B, url, a, stock, back, sheets } = await backPo("PF27G1");
  const amount = async () => (await get(`/api/receipts?contractId=${B.contract.id}`)).orders[0].receipt.amount;
  const paper = async () => { const [led, pay] = await sheets(), end = (g) => Math.max(...g.cells.map((c) => c.r)); const v = (g, f) => (g.cells.find(f) || {}).v;
    return [v(led, (c) => c.r === end(led) && c.c === 10), v(pay, (c) => c.r === end(pay) && c.c === 11), v(pay, (c) => c.c === 11 && c.r === (pay.cells.find((x) => x.v === "冲" && x.s === "l_cell_red") || { r: 1 }).r)]; };
  ok(await back(20));
  const doc = await styleOf(B.style.id), price = a.price + 5;
  for (const m of doc.materials) for (const l of m.lines) if (l.poId && l.color === a.color) l.price = price;
  ok(await call("PUT", `/api/styles/${doc.id}`, { doc, version: doc.version }));
  const [total, payable, minus] = await paper();
  assertClose(minus, -20 * price, "冲按新价");
  assertClose(total, payable);
  const row = (await get(url)).rows.find((r) => r.color === a.color), save = (more) => call("PUT", url, { rows: [{ key: row.key, checked: true, ...more }] });
  ok(await save({ checked: false }));
  assert.ok(!(await stock()));
  const others = await amount();
  assertClose((await paper())[0], others, "点了修改：冲先不算");
  ok(await save());
  assertClose(await amount(), total, "再存一次：列表跟台账一样");
  assertClose(await amount(), others + (a.qty - 20) * price);
  assertClose((await stock()).price, price);
  assert.match((await save({ qty: 19 })).body.error, /不能比冲的少，先撤销冲/);
  ok(await save({ qty: 20 }));
  assertClose((await stock()).qty, 0);
});

test("冲：第一批剩的校正掉了，后一批还没出库的照样能冲；用了别的合同库存的料，那张合同再存入库，冲的记录还在", async () => {
  const { B, po, url, a, stock, back, slips, lines } = await backPo("PF27G2");
  const x = (await slips())[0].rows.find((y) => y.color === a.color);
  ok(await call("PUT", "/api/stock/outbound", { refs: x.refs, checked: true, qty: a.qty - 10, contractId: B.contract.id }));
  ok(await call("POST", "/api/stock/fixes", { key: (await stock()).key, qty: 0 }));
  ok(await call("POST", `${url}/batches`));
  ok(await call("PUT", url, { batch: 1, date: "2026-11-03", rows: [{ key: a.key, checked: true, qty: 50 }] }));
  ok(await back(20));
  assertClose((await stock()).qty, 0);
  assertClose((await lines()).flatMap((l) => l.batches).filter((b) => b.rb === 1).reduce((n, b) => n + b.picked, 0), 30, "第二批少带 20");

  // 第二张合同：入库、出库、退库、冲，同一行还用了第一张合同的库存
  const f = B.style.materials.filter((m) => m.kind === "fabric")[1];
  const po2 = ok(await call("POST", `/api/contracts/${B.contract.id}/purchase-orders`, { supplier: f.supplier, poNo: "ML002", keys: keysOf(f).slice(0, 1) })).order, url2 = `/api/purchase-orders/${po2.id}/receipt`;
  const doc = await styleOf(B.style.id);
  doc.materials.find((m) => m.id === f.id).lines[0].batches.push({ date: "2026-11-02", bolts: null, picked: 5, extraFee: null, src: po.id, use: true, price: 1 });
  ok(await call("PUT", `/api/styles/${doc.id}`, { doc, version: doc.version }));
  const r = ok(await call("PUT", url2, { date: "2026-11-01", rows: (await get(url2)).rows.map((y) => ({ key: y.key, checked: true })) })).rows[0];
  const s2 = (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.find((s) => s.po === po2.id && !s.ret);
  ok(await call("PUT", "/api/stock/outbound", { refs: s2.rows[0].refs, checked: true, contractId: B.contract.id }));
  ok(await call("POST", "/api/stock/outbound/returns", { refs: s2.rows[0].refs, factory: s2.factory, qty: 8, date: "2026-11-04", contractId: B.contract.id }));
  ok(await call("POST", `${url2}/backs`, { date: "2026-11-05", items: [{ key: r.key, qty: 8 }] }));
  const cut = async () => (await styleOf(B.style.id)).materials.find((m) => m.id === f.id).lines[0].batches.reduce((n, b) => n + (b.cut || 0), 0);
  assertClose(await cut(), 8);
  ok(await call("PUT", url, { batch: 0, date: "2026-10-31" }));
  assertClose(await cut(), 8, "第一张合同改了入库日期，不动第二张的冲");
});

test("冲：追加单冲了，先少带追加单自己的出库；后一批撤销不了（冲过那批的料）", async () => {
  const { url, a, slips, po } = await backPo("PF27G3");
  const add = ok(await call("POST", `/api/purchase-orders/${po.id}/append`, { poNo: "ML001A", lines: [{ key: (await get(`/api/purchase-orders/${po.id}`)).lines.find((l) => l.color === a.color).key, qty: 50 }] })).order;
  const url2 = `/api/purchase-orders/${add.id}/receipt`, r = ok(await call("PUT", url2, { date: "2026-11-02", rows: (await get(url2)).rows.map((y) => ({ key: y.key, checked: true })) })).rows[0];
  ok(await call("POST", `${url2}/backs`, { date: "2026-11-05", items: [{ key: r.key, qty: 30 }] }));
  const all = (await get(`/api/stock/outbound?contractId=${po.contractId}`)).slips, sum = (id) => all.filter((s) => s.po === id).flatMap((s) => s.rows).filter((y) => y.color === a.color).reduce((n, y) => n + y.qty, 0);
  assertClose(sum(add.id), 20, "追加单 50 − 30");
  assertClose(sum(po.id), a.qty, "原单不动");
  // 原单第二批只来了另一种颜色，冲了它，这批就不能撤销
  const b = (await get(url)).rows.find((y) => y.color !== a.color);
  ok(await call("PUT", url, { batch: 0, rows: [{ key: b.key, qty: 0, checked: true }] }));
  ok(await call("POST", `${url}/batches`));
  ok(await call("PUT", url, { batch: 1, date: "2026-11-03", rows: [{ key: b.key, checked: true, qty: 40 }, { key: a.key, checked: true, qty: 0 }] }));
  ok(await call("POST", `${url}/backs`, { date: "2026-11-05", items: [{ key: b.key, qty: 15 }] }));
  assert.match((await call("PUT", url, { batch: 1, clear: true })).body.error, /不能比冲的少/);
});

test("冲：采购单价改了、入库还没再存，冲照入库时的价（入库金额、库存单价不会变成负的）", async () => {
  const { B, url, a, stock, back } = await backPo("PF27H1");
  const amount = async () => (await get(`/api/receipts?contractId=${B.contract.id}`)).orders[0].receipt.amount, was = await amount();
  const doc = await styleOf(B.style.id);
  for (const m of doc.materials) for (const l of m.lines) if (l.poId && l.color === a.color) l.price = a.price * 3;
  ok(await call("PUT", `/api/styles/${doc.id}`, { doc, version: doc.version }));
  const { key } = (await get(url)).rows.find((r) => r.color === a.color);
  ok(await back(0, { items: [{ key, qty: a.qty - 10 }] }));
  assertClose(await amount(), was - (a.qty - 10) * a.price);
  assertClose((await stock()).price, a.price);
});

test("冲：日期早于退库的，退回来的料也算；校正加的库存不当成没发过的；存过出库又撤销冲，再退库不减成本", async () => {
  const { B, url, a, stock, cost, back, slips } = await backPo("PF27H2");
  const s = (await slips())[0], x = s.rows.find((y) => y.color === a.color), at = { refs: x.refs, factory: s.factory, contractId: B.contract.id };
  const r = ok(await call("POST", "/api/stock/outbound/returns", { ...at, qty: 20, date: "2026-11-06" })), no = r.slips.find((y) => y.ret).no;
  const no1 = ok(await back(a.qty - 10)).back;
  let it = await stock();
  assert.deepEqual([it.inQty, it.outQty, it.qty], [10, 0, 10], "只剩退回来的 10");
  ok(await call("DELETE", `${url}/backs`, { no: no1 }));
  ok(await call("DELETE", "/api/stock/outbound/returns", { no, contractId: B.contract.id }));

  const no2 = ok(await back(20)).back;
  ok(await call("POST", "/api/stock/fixes", { key: (await stock()).key, qty: 7 }));
  ok(await call("PUT", url, { rows: [{ key: a.key, checked: true }] }));
  it = await stock();
  assertClose(it.qty, 7, "校正的 7 还在");
  assertClose(it.outQty, a.qty - 20);
  ok(await call("POST", "/api/stock/fixes", { key: it.key, qty: 0 }));

  ok(await call("PUT", "/api/stock/outbound", { refs: x.refs, checked: true, contractId: B.contract.id }));
  ok(await call("DELETE", `${url}/backs`, { no: no2 }));
  ok(await call("POST", "/api/stock/outbound/batches", { ...at, qty: 20, date: "2026-11-07" }));
  ok(await call("POST", "/api/stock/outbound/returns", { ...at, qty: 20, date: "2026-11-08" }));
  assertClose(await cost(), a.qty, "退库不减成本");
});

test("入库点了修改改小：出库还没保存的不拦；有退库的不能改没；两批入库、一批点了修改，冲不会把金额变成负的", async () => {
  const { B, url, a, stock, back, slips } = await backPo("PF27H3");
  const amount = async () => (await get(`/api/receipts?contractId=${B.contract.id}`)).orders[0].receipt.amount;
  const save = (more, batch = 0) => call("PUT", url, { batch, rows: [{ key: a.key, ...more }] });
  ok(await save({ checked: false }));
  ok(await save({ checked: false, qty: a.qty - 30 }));
  const others = await amount();
  ok(await save({ checked: true, qty: a.qty }));
  ok(await call("POST", `${url}/batches`));
  ok(await save({ checked: true, qty: 10 }, 1));
  ok(await back(20));
  ok(await save({ checked: false }));
  assertClose(await amount(), others + 10 * a.price);
  assertClose((await stock()).inQty, 10);
  const row = (await get(url)).rows.find((r) => r.key === a.key);
  assert.equal(row.hist.find((h) => h.back).off, true, "汇总页也不算");
  ok(await save({ checked: true }));
  assertClose((await stock()).inQty, a.qty - 10);

  const s = (await slips()).find((y) => !y.ret && y.rb === 0), two = s.rows.slice(0, 2);
  const no = ok(await call("POST", "/api/stock/outbound/returns", { items: two.map((y) => ({ refs: y.refs, qty: 5 })), factory: s.factory, date: "2026-11-06", contractId: B.contract.id })).slips.find((y) => y.ret).no;
  for (const r of ok(await call("GET", `${url}?batch=0`)).rows.filter((y) => y.color !== a.color && two.some((z) => z.color === y.color))) {
    assert.match((await call("PUT", url, { batch: 0, rows: [{ key: r.key, checked: true, qty: 0 }] })).body.error, /已经出库（或退库）过/);
    ok(await call("PUT", url, { batch: 0, rows: [{ key: r.key, checked: false }] }));
  }
  assert.match((await call("DELETE", "/api/stock/outbound/returns", { no, contractId: B.contract.id })).body.error, /先去采购入库保存/);
});

test("冲：同料同色两个价钱的，点修改再保存，冲还在原来那个价钱上", async () => {
  const { B, url, a, back } = await backPo("PF27H4");
  const doc = await styleOf(B.style.id), m = doc.materials.find((y) => y.kind === "fabric" && y.lines.some((l) => l.poId && l.color === a.color));
  const { id: _i, ...copy } = m;
  doc.materials.push({ ...copy, lines: m.lines.filter((l) => l.color === a.color).map((l) => ({ ...l, price: a.price + 0.5, batches: [], picked: null })) });
  ok(await call("PUT", `/api/styles/${doc.id}`, { doc, version: doc.version }));
  const rows = (await get(url)).rows.filter((r) => r.color === a.color && r.name === a.name);
  assert.deepEqual(rows.map((r) => r.price), [a.price, a.price + 0.5]);
  ok(await call("PUT", url, { rows: rows.map((r) => ({ key: r.key, checked: true })) }));
  ok(await back(5));
  const at = async () => (await get(url)).rows.filter((r) => r.hist.some((h) => h.back)).map((r) => r.price);
  for (const checked of [false, true]) {
    ok(await call("PUT", url, { rows: [{ key: a.key, checked }] }));
    assert.deepEqual(await at(), [a.price], checked ? "保存后" : "点了修改");
  }
});

test("冲按码的：要按码填，哪一码不够拦哪一码；库存每码各减", async () => {
  const url = `/api/purchase-orders/${cfl.id}/receipt`;
  const row = (await get(url)).rows[0], stock = async (size) => (await stockOf(cfl.id)).find((it) => it.baseName === zip.name && it.size === size);
  const [size, , has] = row.got.sizes[0], left = (await stock(size)).qty;
  const back = (it) => call("POST", `${url}/backs`, { items: [{ key: row.key, ...it }] });
  assert.match((await back({ qty: 1 })).body.error, /按码填冲的数量/);
  assert.match((await back({ sizes: { [size]: has + 1 } })).body.error, new RegExp(`${size} 只入库 ${has} `));
  assert.match((await back({ sizes: { [size]: left + 1 } })).body.error, /先退库再冲/);
  if (!left) ok(await call("POST", "/api/stock/fixes", { key: (await stock(size)).key, qty: 1 }));
  const r = ok(await back({ sizes: { [size]: 1 } }));
  assert.deepEqual(r.rows[0].hist.at(-1).sizes, [[size, row.got.sizes[0][1], 1]]);
  const it = await stock(size);
  assert.deepEqual([it.inQty, it.qty], [has - 1, (left || 1) - 1]);
  ok(await call("DELETE", `${url}/backs`, { no: r.back }));
});

test("入库每行的服装工厂：第一次照货号带入；改了只存在这张入库上（货号再改不变），出库默认跟它，出库改过的照旧", async () => {
  const { B, po, url } = await fabricPo("PF2793");
  let rc = ok(await call("PUT", url, { date: "2026-11-01" }));
  const a = rc.rows[0];
  assert.equal(a.factory, B.style.factory, "第一次照货号");
  rc = ok(await call("PUT", url, { rows: [{ key: a.key, factory: "甲厂" }] }));
  assert.deepEqual([rc.rows.find((r) => r.key === a.key).factory, rc.rows.find((r) => r.key === a.key).checked], ["甲厂", a.checked]);
  const doc = await styleOf(B.style.id);
  ok(await call("PUT", `/api/styles/${B.style.id}`, { doc: { ...doc, factory: "货号新厂" }, version: doc.version }));
  rc = await get(url);
  assert.equal(rc.rows.find((r) => r.key === a.key).factory, "甲厂", "货号再改不跟着变");
  assert.ok(rc.rows.filter((r) => r.key !== a.key).every((r) => r.factory === B.style.factory), "存过的行留着当时带入的");
  const outs = () => outsOf(B.style.id, a.color);
  assert.ok(outs().length && outs().every((x) => x.factory === "甲厂"), "出库默认 = 入库那行的服装工厂");
  const slips = (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.filter((s) => s.po === po.id);
  const s = slips.find((y) => y.factory === "甲厂");
  ok(await call("PUT", "/api/stock/outbound/factory", { refs: s.rows.flatMap((x) => x.refs), factory: "乙厂", contractId: B.contract.id }));
  ok(await call("PUT", url, { rows: [{ key: a.key, factory: "丙厂" }] }));
  assert.ok(outs().every((x) => x.factory === "乙厂"), "出库改过的不跟入库");
  ok(await call("PUT", "/api/stock/outbound/factory", { refs: s.rows.flatMap((x) => x.refs), factory: "", contractId: B.contract.id }));
  assert.ok(outs().every((x) => x.factory === "丙厂"), "出库清空 = 回到入库那行的");
  ok(await call("PUT", url, { rows: [{ key: a.key, factory: "" }] }));
  assert.equal((await get(url)).rows.find((r) => r.key === a.key).factory, "货号新厂", "入库清空 = 照货号");
});

test("删掉入库那边的测试退库：ret 的批去掉，后面的批往前挪，照它带的出库 rb 跟着改", async () => {
  const { dropTestReturns } = require("../server/db/drop-returns");
  const { B, po, url } = await fabricPo("PF2794");
  const [a] = (await get(url)).rows;
  ok(await call("PUT", url, { rows: [{ key: a.key, qty: Math.round((a.ordered - 10) * 100) / 100 }] }));
  ok(await call("POST", `${url}/batches`));
  ok(await call("PUT", url, { batch: 1 }));
  const o = t.repos.purchaseOrders.byId(po.id);
  // 造一份老数据：第二批前面夹一批退库，带的出库记 rb = 2
  t.repos.purchaseOrders.setReceipts(po.id, [o.receipts[0], { date: "2026-11-02", ret: true, rows: [{ ...o.receipts[0].rows[0], qty: 1 }] }, o.receipts[1]], o.receiptNo);
  for (const x of outsOf(B.style.id, a.color).filter((y) => y.rb === 1)) {
    const cur = t.repos.materials.lineBatches(x.materialId, x.colorIdx);
    t.repos.materials.setLineBatches(x.materialId, x.colorIdx, cur.batches.map((b, i) => (i === x.batch - 1 ? { ...b, rb: 2 } : b)));
  }
  assert.equal(dropTestReturns(t.db), 1);
  assert.equal(dropTestReturns(t.db), 0, "再跑一次没东西");
  assert.equal(t.repos.purchaseOrders.byId(po.id).receipts.length, 2);
  assert.deepEqual(outsOf(B.style.id, a.color).map((x) => x.rb), [0, 1]);
});

test("出库不跟死入库：每批可改出库工厂（入库再存也不丢）；自己加一批（号接着排，不超过库存，入库再存不动它）；只有自己加的能删", async () => {
  const { B, po, url } = await fabricPo("PF2791");
  ok(await call("PUT", url, { date: "2026-11-01" }));
  const slipsOf = async () => (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.filter((s) => s.po === po.id);
  let [s] = await slipsOf();
  const row = s.rows[0];
  const refs = s.rows.flatMap((r) => r.refs);
  const old = s.factory;

  // 改出库工厂：整张单换到乙厂，号是乙厂自己的
  let r = ok(await call("PUT", "/api/stock/outbound/factory", { refs, factory: "乙厂", contractId: B.contract.id }));
  s = r.slips.find((x) => x.po === po.id);
  assert.equal(s.factory, "乙厂");
  assert.notEqual(old, "乙厂");
  const base = s.mainNo;
  assert.equal(s.no, `${base}A`, "换了工厂：还是这张合同的第一张");
  ok(await call("PUT", url, { date: "2026-11-02" })); // 入库再存：重新带出库，改过的工厂留着
  [s] = await slipsOf();
  assert.deepEqual([s.factory, s.date], ["乙厂", "2026-11-02"]);

  // 全出库了（库存 0）：再加一批出不了
  const add = (body) => call("POST", "/api/stock/outbound/batches", { refs: s.rows[0].refs, contractId: B.contract.id, ...body });
  assert.match((await add({ qty: 1 })).body.error, /出库、撤销退库都不能超过库存/);
  // 第一批少出 20，剩下的 15 另外发到丙厂
  ok(await call("PUT", "/api/stock/outbound", { refs: s.rows[0].refs, qty: s.rows[0].qty - 20, checked: true }));
  r = ok(await add({ qty: 15, factory: "丙厂", date: "2026-11-03" }));
  const mine = r.slips.filter((x) => x.po === po.id);
  const extra = mine.find((x) => x.man);
  assert.deepEqual([extra.factory, extra.date, extra.man, extra.rows[0].qty, extra.rows[0].checked], ["丙厂", "2026-11-03", 2, 15, true]);
  assert.equal(extra.no, `${base}B`, "丙厂：接着排 B");
  assert.equal(extra.inNo, mine.find((x) => !x.man).inNo, "写着来自哪张入库单");
  assert.match((await add({ qty: 6 })).body.error, /出库、撤销退库都不能超过库存/, "只剩 5");
  ok(await call("PUT", url, { date: "2026-11-02" })); // 入库再存：自己加的那批不动
  assert.deepEqual((await slipsOf()).filter((x) => x.man).map((x) => [x.factory, x.rows[0].qty]), [["丙厂", 15]]);
  const sheet = await get(`/api/sheets/outbound?${new URLSearchParams({ po: po.id, factory: "丙厂", rb: 0, man: 2 })}`);
  assert.ok(sheet.sheets[0].cells.some((c) => typeof c.v === "string" && c.v.includes(extra.no)), "导出那一张");

  // 撤销出库：后加的整张删；照入库带的回到没保存（数照入库）
  const del = (rs) => call("DELETE", "/api/stock/outbound/batches", { refs: rs, contractId: B.contract.id });
  ok(await del(extra.rows.flatMap((x) => x.refs)));
  assert.equal((await slipsOf()).filter((x) => x.man).length, 0);
  ok(await del(s.rows[0].refs));
  const back = (await slipsOf()).find((x) => x.key === s.key);
  assert.deepEqual([back.saved, back.rows[0].checked, back.rows[0].qty], [false, false, back.rows[0].ref]);
  assert.equal(row.unit, s.rows[0].unit);
});

test("再出一批按码：哪一码超过这一码的库存就拦，几码合起来够也不行", async () => {
  const items = (await stockOf(cfl.id)).filter((it) => it.baseName === zip.name && it.size);
  const least = items.reduce((a, b) => (b.qty < a.qty ? b : a));
  const most = items.reduce((a, b) => (b.qty > a.qty ? b : a));
  assert.ok(items.reduce((t, it) => t + it.qty, 0) > least.qty + 1 && most.qty > least.qty, "几码合起来够");
  const slip = (await get(`/api/stock/outbound?contractId=${S.contract.id}`)).slips.find((x) => x.po === cfl.id && !x.man && x.rows.some((r) => r.name === zip.name));
  const refs = slip.rows.find((r) => r.name === zip.name).refs;
  const r = await call("POST", "/api/stock/outbound/batches", { refs, sizes: { [least.size]: least.qty + 1 } });
  assert.match(r.body.error, /出库、撤销退库都不能超过库存/);
});

test("「＋ 出库」一次出几种料：合成一张出库单（号尾 -2），没填数的不出", async () => {
  const { B, po, url } = await fabricPo("PF2792");
  ok(await call("PUT", url, { date: "2026-11-01" }));
  let [s] = (await get(`/api/stock/outbound?contractId=${B.contract.id}`)).slips.filter((x) => x.po === po.id);
  assert.ok(s.rows.length >= 2);
  for (const x of s.rows) ok(await call("PUT", "/api/stock/outbound", { refs: x.refs, qty: x.qty - 10, checked: true }));
  const items = s.rows.map((x, i) => ({ refs: x.refs, qty: i < 2 ? 4 : 0 }));
  const r = ok(await call("POST", "/api/stock/outbound/batches", { items, factory: "丁厂", date: "2026-11-05", contractId: B.contract.id }));
  const extra = r.slips.filter((x) => x.po === po.id && x.man);
  assert.equal(extra.length, 1, "一张单");
  assert.deepEqual([extra[0].man, extra[0].factory, extra[0].rows.length, extra[0].rows.map((x) => x.qty)], [2, "丁厂", 2, [4, 4]]);
  assert.match((await call("POST", "/api/stock/outbound/batches", { items: [{ refs: s.rows[0].refs, qty: 7 }], contractId: B.contract.id })).body.error, /出库、撤销退库都不能超过库存/, "只剩 6");
});

test("一条料换过合同：在老合同上撤销一批出库，回给页面的也带新合同的单（批次挪了位）；撤销出库按这条料两张合同收到的一起比", async () => {
  const B = await season("PF27M1", "王芳"), cid = B.contract.id;
  // 第二个货号同样的料，留在老合同上
  const { style: s2 } = ok(await call("POST", `/api/contracts/${cid}/styles`, { artNo: "同料" }));
  const doc = { ...(await styleOf(B.style.id)), artNo: "同料" };
  ok(await call("PUT", `/api/styles/${s2.id}`, { doc, version: s2.version }));
  const fab = async (id, n) => (await styleOf(id)).materials.filter((m) => m.kind === "fabric")[n];
  const [mine, other, f2] = [await fab(B.style.id, 0), await fab(s2.id, 0), await fab(B.style.id, 1)];
  const make = async (poNo, keys) => ok(await call("POST", `/api/contracts/${cid}/purchase-orders`, { supplier: mine.supplier, poNo, keys })).order;
  const p1 = await make("ML001", [keysOf(mine)[0], keysOf(other)[0]]), p2 = await make("ML002", [keysOf(f2)[0]]);
  const slip = async (po) => (await get(`/api/stock/outbound?contractId=${cid}`)).slips.find((s) => s.po === po.id && !s.ret && !s.man);
  const refs = (s) => s.rows.flatMap((x) => x.refs).filter((r) => r.materialId === mine.id);
  const out = async (method, path, body) => ok(await call(method, `/api/stock/outbound${path}`, { contractId: cid, ...body }));
  ok(await call("PUT", `/api/purchase-orders/${p1.id}/receipt`, { date: "2026-11-01" }));
  // 老合同：先出一部分，再自己加一张 10
  const s1 = await slip(p1), sent = 50;
  await out("PUT", "", { refs: refs(s1), qty: sent, checked: true });
  const extra = async (s) => (await out("POST", "/batches", { refs: refs(s), factory: s1.factory, qty: 10, date: "2026-11-02" })).slips.find((x) => x.po === s.po && x.man);
  const old = await extra(s1);
  ok(await call("PUT", `/api/purchase-orders/${p2.id}`, { add: [keysOf(mine)[0]] })); // 挪到第二张合同，再入库出库
  ok(await call("PUT", `/api/purchase-orders/${p2.id}/receipt`, { date: "2026-11-02" }));
  await out("PUT", "", { refs: refs(await slip(p2)), qty: 1, checked: true });
  const was = refs(await slip(p2))[0].batch;
  const gone = await out("DELETE", "/batches", { refs: refs(old) });
  assert.ok(gone.pos.includes(p2.id), "新合同的单也回");
  assert.equal(refs(gone.slips.find((s) => s.po === p2.id))[0].batch, was - 1, "前面删了一批，后面的往前挪一位");
  // 在老合同上退的比老合同发的多（两张合同一共收到的够）：撤销新合同加的那张就不够了，要拦
  const added = await extra(await slip(p2));
  await out("POST", "/returns", { refs: refs(await slip(p1)), factory: s1.factory, qty: sent + 6, date: "2026-11-03" });
  assert.match((await call("DELETE", "/api/stock/outbound/batches", { refs: refs(added), contractId: cid })).body.error, /收到的比退回来的少/);
});

test("单据上的业务员照货号的；按工厂导出时，追加过（锁住）的采购合同也只列这个工厂的", async () => {
  const B = await season("PF27F1", "王芳"), cid = B.contract.id;
  const { style: s2 } = ok(await call("POST", `/api/contracts/${cid}/styles`, { artNo: "乙款" }));
  ok(await call("PUT", `/api/styles/${s2.id}`, { doc: { ...(await styleOf(B.style.id)), artNo: "乙款", factory: "乙厂" }, version: s2.version }));
  const fab = async (id) => (await styleOf(id)).materials.find((m) => m.kind === "fabric");
  const mine = await fab(B.style.id), key = keysOf(mine)[0];
  const po = ok(await call("POST", `/api/contracts/${cid}/purchase-orders`, { supplier: mine.supplier, poNo: "ML001", keys: [key, keysOf(await fab(s2.id))[0]] })).order;
  assert.equal((await get(`/api/purchase-orders/${po.id}/receipt`)).contract.salesperson, "王芳", "季节上的业务员是李婧，入库照货号的");
  ok(await call("POST", `/api/purchase-orders/${po.id}/append`, { poNo: "ML001A", lines: [{ key, qty: 5 }] }));
  const sheets = async (q) => (await get(`/api/sheets/contract?${new URLSearchParams({ id: cid, ...q })}`)).sheets;
  const has = (list, v) => list.map((s) => s.cells.some((c) => c.v === v));
  assert.deepEqual(has(await sheets({ types: "po" }), "乙款"), [true, false], "不筛：原单两个货号，追加单只有一个");
  assert.deepEqual(has(await sheets({ types: "po", factory: "乙厂" }), "乙款"), [true]);
  assert.deepEqual(has(await sheets({ types: "po", factory: "乙厂" }), B.style.artNo), [false], "别家工厂的不列");
  assert.deepEqual(has(await sheets({ types: "fabric" }), "王芳"), [true, true], "面料表");
});

test("冲：入库点了修改还没存的时候，出库、冲都不让多存；别的货号存过的出库照样拦入库改少；入库加过再冲，带入的数不会减过头", async () => {
  const { B, url, a, stock, cost, back, slips } = await backPo("PF27I1"), at = { contractId: B.contract.id };
  const save = (more, batch = 0) => call("PUT", url, { batch, rows: [{ key: a.key, ...more }] });
  const auto = async (rb) => { const s = (await slips()).find((y) => !y.ret && y.rb === rb); return s && { s, x: s.rows.find((y) => y.color === a.color) }; };
  // 两批，冲得比第一批还多：第二批点了修改，冲先不算，第一批的出库不能照多的存
  ok(await call("POST", `${url}/batches`));
  ok(await save({ checked: true, qty: 10 }, 1));
  const no = ok(await back(a.qty + 5)).back;
  ok(await call("PUT", url, { batch: 1, rows: (await get(`${url}?batch=1`)).rows.map((r) => ({ key: r.key, checked: false })) }));
  assert.match((await call("PUT", "/api/stock/outbound", { refs: (await auto(0)).x.refs, checked: true, ...at })).body.error, /先去采购入库保存/);
  assert.match((await back(a.qty)).body.error, /先保存再冲|只入库/);
  ok(await save({ checked: true }, 1));
  assert.deepEqual([(await stock()).inQty, (await stock()).qty], [5, 0]);
  ok(await call("DELETE", `${url}/backs`, { no }));

  // 存了出库以后入库又加了 50，冲 50：冲的是加的那些，出库带入的数不动，再出再退成本不变
  const { s, x } = await auto(0);
  ok(await call("PUT", "/api/stock/outbound", { refs: x.refs, checked: true, ...at }));
  ok(await save({ checked: true, qty: a.qty + 50 }));
  ok(await back(50));
  assertClose((await auto(0)).x.ref, a.qty);
  const was = await cost();
  ok(await call("POST", "/api/stock/outbound/returns", { items: [{ refs: x.refs, qty: 20 }], factory: s.factory, date: "2026-11-07", ...at }));
  assertClose(await cost(), was);
  assert.match((await call("PUT", url, { date: "0002-12-21" })).body.error, /日期不对/);
});
