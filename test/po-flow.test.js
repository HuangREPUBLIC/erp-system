"use strict";
// 物料页生成采购合同、使用库存（少订）、按码入库 / 出库 / 库存、按码追加、导出整个订单选表、单据上的业务员按货号。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, receiveSaved, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { assertClose } = require("./helpers/expected");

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
  rc = ok(await call("PUT", `/api/purchase-orders/${cfl.id}/receipt`, { rows: [{ key: row.key, sizes: want, checked: true }] }));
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
  ok(await call("PUT", "/api/stock/outbound", { refs: r.refs, sizes: { ...want, S: want.S - 3 } }));
  items = await stockOf(cfl.id);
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
  assert.match(over.body.error, /出库不能超过库存/);
  // 入库改到比已出库的还少：拦住（库存不能变负）
  const bad = await call("PUT", `/api/purchase-orders/${cfl.id}/receipt`, { rows: [{ key: row.key, qty: 1, checked: true }] });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /入库改少、退库都不能超过库存/);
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
  assert.equal(all.length, po.length + 2 + 3 * 2, "总表 + 成本表 + 两个货号各三张 + 采购合同");
  assert.deepEqual(ok(await pv("master,mark")).sheets.map((s) => s.name).slice(1).map((n) => n.split("-").pop()), ["唛头表", "唛头表"]);
  assert.match((await pv("")).body.error, /没有勾要导出的表/);
  assert.equal((await pv("nope")).status, 400);
  const file = await call("GET", `/api/contracts/${S.contract.id}/export?types=master`);
  assert.equal(file.status, 200);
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
  assert.equal(ledger.filter((c) => c.c === 1 && c.r > 2).length, 3, "入库台账按批列：第一批两种颜色 + 第二批一种");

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

test("退库：工厂退回仓库，单独一批，号字头「退」；加库存，不算采购金额，不带出库；有入库就能退，不能超过入过库的；修正后再存少了也拦", async () => {
  const { B, po, url } = await fabricPo("PF2790");
  let rc = ok(await call("PUT", url, { date: "2026-11-01" }));
  const no = rc.order.receiptNo;
  const a = rc.rows[0];
  const stock = async () => (await stockOf(po.id)).find((x) => x.color === a.color);
  assertClose((await stock()).qty, 0, "入库全带出库了");

  rc = ok(await call("POST", `${url}/batches`, { ret: true }));
  assert.deepEqual([rc.batch, rc.order.batches[1].no, rc.order.batches[1].ret], [1, `退${no.slice(1)}B`, true]);
  assert.ok(rc.rows.every((r) => r.qty === 0), "退库默认 0，退多少自己填");
  assert.match((await call("PUT", url, { batch: 1, rows: [{ key: a.key, qty: a.qty + 1, checked: true }] })).body.error, /退库不能超过这个数/);
  assert.equal((await call("PUT", url, { batch: 1, rows: [{ key: a.key, qty: -5 }] })).status, 400, "不收负数");
  rc = ok(await call("PUT", url, { batch: 1, date: "2026-11-03", rows: [{ key: a.key, qty: 5, checked: true }] }));
  assert.equal(rc.rows.find((r) => r.key === a.key).qty, 5);
  assertClose(rc.order.batches[1].amount, -5 * a.price, "退库金额记负的");
  assert.deepEqual(rc.rows.find((r) => r.key === a.key).hist.map((h) => [h.qty, !!h.ret]), [[a.qty, false], [-5, true]], "明细里退库是负的");
  assertClose((await stock()).qty, 5, "加库存");
  assert.deepEqual(outsOf(B.style.id, a.color).map((x) => x.rb), [0], "跟出库没关系");
  const cell = (sheet, r, c) => sheet.sheets[0].cells.find((x) => x.r === r && x.c === c).v;
  const slip = await get(`/api/sheets/receipt?id=${po.id}&batch=1`);
  assert.ok(slip.sheets[0].cells.some((c) => c.v === "退库单"));
  assert.equal(cell(slip, 3, 1), `退库单号：退${no.slice(1)}B`);

  // 再退一次：两次加起来不能超过入过库的
  rc = ok(await call("POST", `${url}/batches`, { ret: true }));
  assert.match((await call("PUT", url, { batch: 2, rows: [{ key: a.key, qty: a.qty - 4, checked: true }] })).body.error, /入过库 [\d.]+ .*退库不能超过这个数/);
  ok(await call("PUT", url, { batch: 2, clear: true }));

  // 出库手改过（不再跟入库）；修正第一批入库（行打开），再存成比已出库少：拦住（以前会让库存变负）
  const out = outsOf(B.style.id, a.color)[0];
  ok(await call("PUT", "/api/stock/outbound", { materialId: out.materialId, colorIdx: out.colorIdx, batch: out.batch, qty: out.qty, checked: true }));
  ok(await call("PUT", url, { batch: 0, rows: [{ key: a.key, checked: false }] }));
  const r = await call("PUT", url, { batch: 0, rows: [{ key: a.key, qty: 1, checked: true }] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal((await call("PUT", url, { batch: 0, rows: [{ key: a.key, qty: 1 }] })).status, 400, "页面上是先改数、再点保存：改数那一下就拦");
  ok(await call("PUT", url, { batch: 0, rows: [{ key: a.key, qty: a.qty, checked: true }] }));
  assertClose((await stock()).qty, 5);
});

test("按码的退库：要按码填；哪一码退的超过这一码入过库的就拦", async () => {
  const url = `/api/purchase-orders/${cfl.id}/receipt`;
  const rc = ok(await call("POST", `${url}/batches`, { ret: true }));
  const row = rc.rows.find((r) => r.name === zip.name && r.ordSizes);
  const batch = rc.batch;
  const [size, , got] = row.priorSizes[0];
  assert.match((await call("PUT", url, { batch, rows: [{ key: row.key, qty: 1, checked: true }] })).body.error, /按码填退库数/);
  assert.match((await call("PUT", url, { batch, rows: [{ key: row.key, sizes: { [size]: got + 1 }, checked: true }] })).body.error, new RegExp(`${size} 入过库`));
  const before = (await stockOf(cfl.id)).find((it) => it.baseName === zip.name && it.size === size).qty;
  const done = ok(await call("PUT", url, { batch, rows: [{ key: row.key, sizes: { [size]: 1 }, checked: true }] }));
  assert.equal(done.rows.find((r) => r.key === row.key).qty, 1);
  assertClose((await stockOf(cfl.id)).find((it) => it.baseName === zip.name && it.size === size).qty, before + 1);
  ok(await call("PUT", url, { batch, clear: true }));
});

test("出库不跟死入库：每批可改出库工厂（入库再存也不丢）；自己加一批（号尾 -2，不超过库存，入库再存不动它）；只有自己加的能删", async () => {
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
  const base = r.slips.length && s.mainNo.replace(/-\d+$/, "");
  assert.equal(s.mainNo, `${base}-2`, "换了工厂：号跟原来那个工厂的分开");
  assert.equal(s.no, `${base}-2A`);
  ok(await call("PUT", url, { date: "2026-11-02" })); // 入库再存：重新带出库，改过的工厂留着
  [s] = await slipsOf();
  assert.deepEqual([s.factory, s.date], ["乙厂", "2026-11-02"]);

  // 全出库了（库存 0）：再加一批出不了
  const add = (body) => call("POST", "/api/stock/outbound/batches", { refs: s.rows[0].refs, contractId: B.contract.id, ...body });
  assert.match((await add({ qty: 1 })).body.error, /出库不能超过库存/);
  // 第一批少出 20，剩下的 15 另外发到丙厂
  ok(await call("PUT", "/api/stock/outbound", { refs: s.rows[0].refs, qty: s.rows[0].qty - 20, checked: true }));
  r = ok(await add({ qty: 15, factory: "丙厂", date: "2026-11-03" }));
  const mine = r.slips.filter((x) => x.po === po.id);
  const extra = mine.find((x) => x.man);
  assert.deepEqual([extra.factory, extra.date, extra.man, extra.rows[0].qty, extra.rows[0].checked], ["丙厂", "2026-11-03", 2, 15, true]);
  assert.equal(extra.no, `${base}-3A-2`, "丙厂又是一个号");
  assert.equal(extra.inNo, mine.find((x) => !x.man).inNo, "写着来自哪张入库单");
  assert.match((await add({ qty: 6 })).body.error, /出库不能超过库存/, "只剩 5");
  ok(await call("PUT", url, { date: "2026-11-02" })); // 入库再存：自己加的那批不动
  assert.deepEqual((await slipsOf()).filter((x) => x.man).map((x) => [x.factory, x.rows[0].qty]), [["丙厂", 15]]);
  const sheet = await get(`/api/sheets/outbound?${new URLSearchParams({ po: po.id, factory: "丙厂", rb: 0, man: 2 })}`);
  assert.ok(sheet.sheets[0].cells.some((c) => typeof c.v === "string" && c.v.includes(extra.no)), "导出那一张");

  // 删：照入库带的不能删，自己加的能删
  const del = (rs) => call("DELETE", "/api/stock/outbound/batches", { refs: rs, contractId: B.contract.id });
  assert.match((await del(s.rows[0].refs)).body.error, /照入库带的出库不能删/);
  ok(await del(extra.rows.flatMap((x) => x.refs)));
  assert.equal((await slipsOf()).filter((x) => x.man).length, 0);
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
  assert.match(r.body.error, /出库不能超过库存/);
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
  assert.match((await call("POST", "/api/stock/outbound/batches", { items: [{ refs: s.rows[0].refs, qty: 7 }], contractId: B.contract.id })).body.error, /出库不能超过库存/, "只剩 6");
});
