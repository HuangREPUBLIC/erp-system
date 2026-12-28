"use strict";
// 货号读写：整份保存、读回、版本冲突、复制、删除、校验、最近改过的货号。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, ADMIN, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { assertClose } = require("./helpers/expected");
const { batchesOf } = require("../shared/calc");

let t, admin, op, contract, packings;
before(async () => {
  t = await startApp();
  admin = await t.login(ADMIN);
  op = await t.login(OPERATOR);
  contract = (await t.api("POST", "/api/contracts", { contractNo: "FW2728" }, op)).body.contract;
  packings = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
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
    id: undefined, contractId: undefined, version: undefined, seq: undefined, salesperson: undefined, compositionReal: undefined,
    createdAt: undefined, updatedAt: undefined, createdBy: undefined, updatedBy: undefined,
    packings: doc.packings.map((p) => ({ packingId: p.packingId, target: p.target, qty: p.qty })),
    // 采购合同号不在物料上录了（改成订单里的采购订单），物料行多了 poId；
    // 领料改成分批（样本还是老的一行一个领料数，读回来是一批，合计照旧）
    materials: doc.materials.map((m) => ({
      ...m, id: undefined, seq: undefined, purchaseNo: undefined, sizeSpecs: m.sizeSpecs || {}, sizeSpecUnit: m.sizeSpecUnit || "",
      roundQty: m.roundQty ?? null, // 「四舍五入」开关：没动过是 null（按单位）
      lines: m.lines.map(({ poId: _p, ...l }) => ({ ...l, part: undefined, batches: batchesOf(l) })), // 部位按行存，样本只有物料上一个
    })),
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

test("新建货号是空的，货号在同一合同里不能重复", async () => {
  const s = await createStyle("NEW-1");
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

test("工费的服装工厂跟着货号的服装工厂，不另选", async () => {
  const s = await createStyle("LAB-1");
  const r = await saveFixture(s);
  const doc = r.body.style;
  doc.factory = "测试服装厂";
  for (const m of doc.materials) if (m.kind === "labor") m.supplier = "别的厂";
  const saved = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: doc.version }, op);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const labor = saved.body.style.materials.filter((m) => m.kind === "labor");
  assert.ok(labor.length && labor.every((m) => m.supplier === "测试服装厂"));
});

test("版本号不对（别人刚改过）返回 409", async () => {
  const s = await createStyle("VER-1");
  await saveFixture(s);
  const stale = await saveFixture(s); // 还拿着旧版本号
  assert.equal(stale.status, 409);
});

test("校验：负的附加费用照存（采购出库页改）；尺码带小数点、超过 12 个色组都不让存；自己加的尺码、5 个色组可以", async () => {
  const s = await createStyle("BAD-1");
  const base = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const put = (doc, version = s.version) => t.api("PUT", `/api/styles/${s.id}`, { doc, version }, op);

  // 出库批次货号页上不改、原样带回：老表导入的负附加费用不挡保存（在采购出库页改）
  const n = await createStyle("NEG-1");
  const neg = { ...structuredClone(base), artNo: n.artNo };
  neg.materials[7].lines[0].extraFee = -1;
  assert.equal((await t.api("PUT", `/api/styles/${n.id}`, { doc: neg, version: n.version }, op)).status, 200);

  const dot = await put({ ...structuredClone(base), sizes: ["XS", "6.5"] });
  assert.equal(dot.status, 400);
  assert.match(dot.body.error, /小数点/);

  const many = structuredClone(base);
  many.colors = Array.from({ length: 13 }, (_, i) => ({ idx: i + 1, name: `C${i + 1}`, ratio: {} }));
  assert.equal((await put(many)).status, 400);

  const custom = structuredClone(base);
  custom.sizes = ["XS", "S", "M", "L", "XL", "XXXL"];
  custom.colors = [1, 2, 3, 4, 5].map((idx) => ({ idx, name: `C${idx}`, ratio: { XS: 1, XXXL: 2 } }));
  const ok = await put(custom);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.style.sizes, custom.sizes);
  assert.equal(ok.body.computed.perBox, 15);
});

test("存不上时带出错位置 field（跟页面 data-p 一样的路径，最里层的准），前端照它跳过去改", async () => {
  const s = await createStyle("FIELD-1");
  const base = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const fieldOf = async (edit) => {
    const doc = structuredClone(base);
    edit(doc);
    const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
    assert.equal(r.status, 400, JSON.stringify(r.body));
    return r.body.field;
  };
  assert.equal(await fieldOf((d) => { d.materials[3].lines[1].price = -1; }), "materials.3.lines.1.price");
  assert.equal(await fieldOf((d) => { d.materials[7].lines[0].batches = [{ date: "10月1日", picked: 1 }]; }), "materials.7.lines.0.batches");
  assert.equal(await fieldOf((d) => { d.materials[5].supplier = "x".repeat(51); }), "materials.5.supplier");
  assert.equal(await fieldOf((d) => { d.materials[0].kind = "x"; }), "materials.0");
  assert.equal(await fieldOf((d) => { d.artNo = ""; }), "artNo");
  assert.equal(await fieldOf((d) => { d.colors[1].ratio.M = -1; }), "colors.1.ratio.M");
  assert.equal(await fieldOf((d) => { d.packings[0].target = 1.5; }), "packings.0.target");
  assert.equal(await fieldOf((d) => { d.sizes = ["XS", "6.5"]; }), "sizes");
});

test("分数：只存用到的；勾了没填数的也记得；旧页面不认识 used，填了数照样存", async () => {
  const s = await createStyle("PK-1");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  doc.packings[1].used = true; // 勾了非正配但还没填数
  doc.packings[3] = { ...doc.packings[3], used: false, target: 0 }; // 纸盒正配不用了（页面取消勾选时会把数清掉）
  doc.packings[4] = { ...doc.packings[4], used: false, qty: { 1: { XS: 5 } } }; // 旧页面：没勾但填了数
  const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = (await t.api("GET", `/api/styles/${s.id}`, undefined, op)).body.style.packings;
  assert.deepEqual(got.map((p) => p.used), [true, true, false, false, true, false]);
  assert.equal(got[3].target, 0);
  assert.deepEqual(got[4].qty, { 1: { XS: 5 } });
});

test("实裁数、出运数：只存改过的格子（0 也存），出运数跟着进决算；负数不让存；复制货号不带", async () => {
  const s = await createStyle("PK-Q3");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const k = doc.packings.findIndex((p) => p.used !== false && (Number(p.target) > 0 || Object.keys(p.qty || {}).length));
  const size = doc.sizes[1];
  doc.packings[k].inQty = { 1: { [size]: 0, [doc.sizes[0]]: null }, 99: { [size]: 5 } };
  doc.packings[k].shipQty = { 1: { [doc.sizes[0]]: 3 } };
  let r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = (await t.api("GET", `/api/styles/${s.id}`, undefined, op)).body;
  assert.deepEqual(got.style.packings[k].inQty, { 1: { [size]: 0 } }, "空的不存，不存在的色组不存，0 照存");
  assert.deepEqual(got.style.packings[k].shipQty, { 1: { [doc.sizes[0]]: 3 } });
  assert.equal(got.computed.packings[k].shipEff[1][size], 0, "出运没填，照入库 0");
  const copy = (await t.api("POST", `/api/styles/${s.id}/copy`, {}, op)).body.style;
  assert.deepEqual(copy.packings[k].inQty, {});
  assert.deepEqual(copy.packings[k].shipQty, {});
  doc.packings[k].shipQty = { 1: { [size]: -1 } };
  r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: got.style.version }, op);
  assert.equal(r.status, 400);
});

test("订单里批量加物料：一次加到几个货号（按色组的各填颜色，单耗按货号）；改单价 / 供应商可以同步到别的货号的同一种物料", async () => {
  const a = await createStyle("BM-1");
  const sa = await saveFixture(a, FIXTURES[0]);
  assert.equal(sa.status, 200, JSON.stringify(sa.body));
  const b = await createStyle("BM-2");
  const sb = await saveFixture(b, FIXTURES[0]);
  assert.equal(sb.status, 200, JSON.stringify(sb.body));
  const get = async (s) => (await t.api("GET", `/api/styles/${s.id}`, undefined, op)).body.style;
  const va = (await get(a)).version;
  const material = { kind: "sewing", label: "主标", name: "织唛主标BM", supplier: "唛头厂", unit: "个", lossRate: 0.1,
    basis: "color", inBagCost: true, inBoxCost: true, price: 0.5 };
  let r = await t.api("POST", `/api/contracts/${contract.id}/materials`, { material, targets: [
    { styleId: a.id, netUse: 1, lines: [{ colorIdx: 1, color: "白" }, { colorIdx: 2, color: "黑" }] },
    { styleId: b.id, netUse: 2, lines: [{ colorIdx: 1, color: "白" }] },
  ] }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.count, 2);
  const na = await get(a), ma = na.materials.at(-1);
  assert.equal(na.version, va + 1);
  assert.equal(ma.name, "织唛主标BM");
  assert.equal(ma.netUse, 1);
  assert.deepEqual(ma.lines.map((l) => [l.colorIdx, l.color, l.price]), [[1, "白", 0.5], [2, "黑", 0.5]]);
  const mb = (await get(b)).materials.at(-1);
  assert.equal(mb.netUse, 2);
  assert.deepEqual(mb.lines.map((l) => [l.colorIdx, l.color, l.price]), [[1, "白", 0.5]]);

  const key = { kind: "sewing", name: "织唛主标BM", supplier: "唛头厂", unit: "个" };
  r = await t.api("POST", `/api/styles/${a.id}/materials/sync`, { ...key, dryRun: true, field: "price", value: 0.6, color: "白" }, op);
  assert.deepEqual(r.body.styles.map((s) => s.artNo), ["BM-2"]);
  r = await t.api("POST", `/api/styles/${a.id}/materials/sync`, { ...key, field: "price", value: 0.6, color: "黑" }, op);
  assert.equal(r.body.count, 0, "b 没有黑色那行");
  r = await t.api("POST", `/api/styles/${a.id}/materials/sync`, { ...key, field: "price", value: 0.6, color: "白" }, op);
  assert.equal(r.body.count, 1);
  assert.equal((await get(b)).materials.at(-1).lines[0].price, 0.6);
  r = await t.api("POST", `/api/styles/${a.id}/materials/sync`, { ...key, field: "supplier", value: "新唛头厂" }, op);
  assert.equal(r.body.count, 1);
  assert.equal((await get(b)).materials.at(-1).supplier, "新唛头厂");

  r = await t.api("POST", `/api/contracts/${contract.id}/materials`, { material, targets: [{ styleId: a.id, netUse: 1, lines: [{ colorIdx: 9, color: "x" }] }] }, op);
  assert.equal(r.status, 400, "不存在的色组");

  // 老表导入的货号（带着负的附加费用，手动保存不让存）也能批量加、能跟着同步
  const old = FIXTURES[1].build();
  old.artNo = "BM-3";
  const c = t.services.styles.createFromDoc(contract.id, old, t.repos.users.byPhone(OPERATOR.phone));
  r = await t.api("POST", `/api/contracts/${contract.id}/materials`, { material, targets: [{ styleId: c, netUse: 1, lines: [{ colorIdx: 1, color: "白" }] }] }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await t.api("POST", `/api/styles/${a.id}/materials/sync`, { ...key, supplier: "新唛头厂", field: "price", value: 0.7, color: "白" }, op);
  assert.equal(r.body.count, 1, JSON.stringify(r.body));
});

test("物料 id 保存前后不变（采购合同按 id 认物料）；前端新起的 id 也沿用", async () => {
  const s = await createStyle("ID-1");
  const r1 = await saveFixture(s);
  const ids = r1.body.style.materials.map((m) => m.id);
  const doc = r1.body.style;
  doc.materials.push({ ...doc.materials[0], id: "client-made-id-1", lines: doc.materials[0].lines.map((l) => ({ ...l, poId: null })) });
  const r2 = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: r1.body.style.version }, op);
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.deepEqual(r2.body.style.materials.map((m) => m.id), [...ids, "client-made-id-1"]);
  // 别的货号拿同一个 id 来存，换一个新的，不会动到这边
  const other = await createStyle("ID-2");
  const r3 = await t.api("PUT", `/api/styles/${other.id}`, { doc: { ...doc, artNo: "ID-2" }, version: other.version }, op);
  assert.equal(r3.status, 200, JSON.stringify(r3.body));
  assert.ok(r3.body.style.materials.every((m) => !ids.includes(m.id) && m.id !== "client-made-id-1"));
});

test("复制货号：新货号带「-副本」，数据一样", async () => {
  const s = await createStyle("FA10131");
  await saveFixture(s, FIXTURES[1]);
  const r = await t.api("POST", `/api/styles/${s.id}/copy`, {}, op);
  assert.equal(r.status, 200);
  const copy = r.body.style;
  assert.equal(copy.artNo, "FA10131-副本");
  const orig = (await t.api("GET", `/api/styles/${s.id}`, undefined, op)).body.style;
  // 复制不带出库（领料批次），也不带附加费用（还没采购）
  const noOut = (d) => ({ ...strip(d), materials: strip(d).materials.map((m) => ({ ...m, lines: m.lines.map(({ batches, picked, bolts, fee, feeNote, ...l }) => l) })) });
  assert.deepEqual(noOut({ ...copy, artNo: orig.artNo }), noOut(orig));
  // 再复制一次不会撞名
  const again = await t.api("POST", `/api/styles/${s.id}/copy`, {}, op);
  assert.equal(again.body.style.artNo, "FA10131-副本2");
});

test("删除货号；合同详情里带件数箱数", async () => {
  const s = await createStyle("DEL-S");
  await saveFixture(s);
  const detail = (await t.api("GET", `/api/contracts/${contract.id}`, undefined, op)).body;
  const card = detail.styles.find((x) => x.id === s.id);
  assert.equal(card.total, 4014);
  assert.equal(card.boxes, 223);

  assert.equal((await t.api("DELETE", `/api/styles/${s.id}`, undefined, op)).status, 200);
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
  // 2 个色组：每块 5 行，裁剪总数那行在第 7 行
  assert.ok(order.cells.some((c) => c.r === 7 && c.c === 5 && c.v === 223), "订单表总箱数 223");
});

test("最近改过的货号：最新保存的在最前，带合同号、修改人、件数", async () => {
  const s = await createStyle("RECENT-1");
  await saveFixture(s);
  const list = (await t.api("GET", "/api/recent", undefined, op)).body.styles;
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

test("附加费用在物料行单价后面填，带备注；算进订料金额（采购合同）和领料金额（成本），可以是负数（让价）", async () => {
  const s = await createStyle("FEE-1");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const line = doc.materials[0].lines[0];
  const before = (await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op)).body;
  Object.assign(line, { fee: 120, feeNote: "少量加价" });
  const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: before.style.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = r.body.style.materials[0].lines[0];
  assert.deepEqual([got.fee, got.feeNote], [120, "少量加价"]);
  const c0 = before.computed.materials[0].lines[0], c1 = r.body.computed.materials[0].lines[0];
  assertClose(c1.pickAmount - c0.pickAmount, 120, "领料金额加上附加费用");
  assertClose(c1.extraFee, 120, "附加费用");
  Object.assign(line, { fee: -10 });
  const neg = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: r.body.style.version }, op);
  assert.equal(neg.status, 200, JSON.stringify(neg.body));
  assert.equal(neg.body.style.materials[0].lines[0].fee, -10);
});

test("领料分批：存读一致，空的批次不存；日期格式不对、超过 60 批不让存", async () => {
  const s = await createStyle("BATCH-1");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const line = doc.materials[0].lines[0];
  line.batches = [
    { date: "2026-10-01", bolts: 10, picked: 200, extraFee: null },
    { date: "", bolts: null, picked: null, extraFee: null },
    { date: "2026-10-09", bolts: 2, picked: 30.5, extraFee: 50 },
  ];
  const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = r.body.style.materials[0].lines[0];
  assert.deepEqual(got.batches, [line.batches[0], line.batches[2]]);
  assert.deepEqual([got.picked, got.bolts], [230.5, 12], "老的几列存合计（旧页面、回退旧版本还看得到）");
  assertClose(r.body.computed.materials[0].lines[0].pickAmount, 230.5 * line.price + 50, "领料金额");

  const put = (d) => t.api("PUT", `/api/styles/${s.id}`, { doc: d, version: r.body.style.version }, op);
  const bad = structuredClone(doc);
  bad.materials[0].lines[0].batches = [{ date: "10月1日", picked: 1 }];
  const r2 = await put(bad);
  assert.equal(r2.status, 400);
  assert.match(r2.body.error, /日期/);
  bad.materials[0].lines[0].batches = Array.from({ length: 61 }, () => ({ picked: 1 }));
  assert.equal((await put(bad)).status, 400);
});

test("按尺码订的物料（拉链）：每码规格存读一致，不是这个货号的尺码不存；规格太长不让存", async () => {
  const s = await createStyle("ZIP-1");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const i = doc.materials.findIndex((m) => m.bySize);
  doc.materials[i].sizeSpecs = { XS: "50cm", S: " 52cm ", XXXL: "99cm" };
  const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.style.materials[i].sizeSpecs, { XS: "50cm", S: "52cm" });
  assert.deepEqual(r.body.style.materials[0].sizeSpecs, {});
  doc.materials[i].sizeSpecs = { XS: "x".repeat(21) };
  assert.equal((await t.api("PUT", `/api/styles/${s.id}`, { doc, version: r.body.style.version }, op)).status, 400);
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const jpegOf = (k) => Buffer.concat([JPEG, Buffer.from([k])]); // 每张不一样，好认
function imageForm(buf = JPEG, size = { width: 800, height: 600 }) {
  const form = new FormData();
  form.append("file", new Blob([buf], { type: "image/jpeg" }), "a.jpg");
  for (const [k, v] of Object.entries(size)) form.append(k, String(v));
  return form;
}

test("款式图：传、看、删；只收 JPG、要宽高、最多 6 张；复制货号连图一起；删货号图也没了", async () => {
  const s = await createStyle("IMG-1");
  const upload = (form, token = op) => t.api("POST", `/api/styles/${s.id}/images`, form, token);
  const up = await upload(imageForm());
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const img = up.body.image;
  assert.deepEqual([img.width, img.height], [800, 600]);

  const raw = await t.api("GET", `/api/images/${img.id}`); // <img> 不带登录
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get("content-type"), "image/jpeg");
  assert.match(raw.headers.get("cache-control"), /immutable/);
  assert.ok(raw.body.equals(JPEG));
  assert.deepEqual((await t.api("GET", `/api/styles/${s.id}`, undefined, op)).body.images, [img]);

  assert.equal((await upload(imageForm(Buffer.from("not a jpeg at all")))).status, 400);
  assert.equal((await upload(imageForm(JPEG, { width: 800 }))).status, 400);
  assert.equal((await upload(imageForm(), null)).status, 401);
  for (let k = 0; k < 5; k++) assert.equal((await upload(imageForm())).status, 200);
  const seventh = await upload(imageForm());
  assert.equal(seventh.status, 400);
  assert.match(seventh.body.error, /最多 6 张/);

  const copy = (await t.api("POST", `/api/styles/${s.id}/copy`, {}, op)).body.style;
  const copied = (await t.api("GET", `/api/styles/${copy.id}`, undefined, op)).body.images;
  assert.equal(copied.length, 6);
  assert.ok(copied.every((x) => x.id !== img.id));
  assert.ok((await t.api("GET", `/api/images/${copied[0].id}`)).body.equals(JPEG));

  assert.equal((await t.api("DELETE", `/api/styles/${copy.id}/images/${img.id}`, undefined, op)).status, 404, "别的货号的图删不了");
  assert.equal((await t.api("DELETE", `/api/styles/${s.id}/images/${img.id}`, undefined, op)).status, 200);
  assert.equal((await t.api("GET", `/api/images/${img.id}`)).status, 404);
  const log = (await t.api("GET", `/api/styles/${s.id}/log`, undefined, op)).body.log;
  assert.ok(log.some((l) => l.action === "加款式图") && log.some((l) => l.action === "删款式图"));

  await t.api("DELETE", `/api/styles/${copy.id}`, undefined, op);
  assert.equal((await t.api("GET", `/api/images/${copied[0].id}`)).status, 404, "删货号图跟着删");
});

test("复制物料带图：同一个货号里、从别的货号都行；一个色组一张的只带新货号有的色组；再发一遍不多出来", async () => {
  const s = await createStyle("COPYIMG-1"), o = await createStyle("COPYIMG-2");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const mats = (await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op)).body.style.materials;
  const m = mats.find((x) => x.lines.length > 1), n = m.lines.length;
  const pics = [];
  for (let k = 0; k < n; k++) pics.push((await t.api("POST", `/api/styles/${s.id}/materials/${m.id}/images`, imageForm(jpegOf(k)), op)).body.image.id);
  await t.api("POST", `/api/styles/${s.id}/images`, imageForm(), op); // 款式图不跟着走
  const bytes = async (id) => (await t.api("GET", `/api/images/${id}`)).body;
  const free = (lines) => lines.map((l) => ({ ...l, poId: null, batches: [] }));

  // 目标货号只有第 2 个色组以后的那几行：第 1 张不带
  const doc2 = { ...withRealPackings(FIXTURES[0].build()), artNo: o.artNo };
  doc2.materials = [{ ...m, id: "copied-material-1", lines: free(m.lines.slice(1)) }, { ...m, id: "copied-material-2", lines: free(m.lines) }];
  assert.equal((await t.api("PUT", `/api/styles/${o.id}`, { doc: doc2, version: o.version }, op)).status, 200);
  const copy = (pairs) => t.api("POST", `/api/styles/${o.id}/materials/images`, { from: s.id, pairs }, op);
  const pairs = [[m.id, "copied-material-1"], [m.id, "copied-material-2"]];
  let r = await copy(pairs);
  assert.equal(r.status, 200);
  const [one, all] = [r.body.materialImages["copied-material-1"], r.body.materialImages["copied-material-2"]];
  assert.deepEqual([one.length, all.length], [n - 1, n]);
  for (let k = 0; k < n; k++) assert.ok((await bytes(all[k].id)).equals(await bytes(pics[k])), "图和先后都一样");
  assert.ok((await bytes(one[0].id)).equals(await bytes(pics[1])), "带的是第 2 个色组那张");
  r = await copy(pairs);
  assert.deepEqual([r.body.materialImages["copied-material-1"].length, r.body.materialImages["copied-material-2"].length], [n - 1, n]);
  assert.equal((await t.api("GET", `/api/styles/${o.id}`, undefined, op)).body.images.length, 0);

  // 批量添加：照这条物料加到别的货号，图也带过去；只勾第 2 个色组的只带那一张
  const { kind, label, name, supplier, unit, basis } = m, part = "";
  const batch = (from) => t.api("POST", `/api/contracts/${contract.id}/materials`, { from, material: { kind, label, name: `${name}-批量`, supplier, unit, basis, part, price: 1 },
    targets: [{ styleId: o.id, netUse: 1, lines: [{ colorIdx: m.lines[1].colorIdx, color: "白" }] }] }, op);
  assert.equal((await batch({ styleId: s.id, materialId: "nope" })).status, 404);
  assert.equal((await batch({ styleId: s.id, materialId: m.id })).status, 200);
  const got = (await t.api("GET", `/api/styles/${o.id}`, undefined, op)).body, batched = got.style.materials.filter((x) => x.name === `${name}-批量`);
  assert.equal(batched.length, 1, "图带不过去的那次整个没加");
  assert.equal(got.materialImages[batched[0].id].length, 1);
  assert.ok((await bytes(got.materialImages[batched[0].id][0].id)).equals(await bytes(pics[1])));

  // 原来的删了，复制的还在；没存上的物料复制不了
  await t.api("DELETE", `/api/styles/${s.id}/images/${pics[0]}`, undefined, op);
  assert.equal((await t.api("GET", `/api/images/${all[0].id}`)).status, 200);
  assert.equal((await copy([[m.id, "not-saved-material"]])).status, 404);
  assert.equal((await copy([["nope", "copied-material-1"]])).status, 404);
});

test("物料图：一条最多 6 张，跟款式图、别的物料各算各的；删一张只少那一张；没存上的物料、别的货号的物料加不了", async () => {
  const s = await createStyle("MATIMG-1");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const [a, b] = (await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op)).body.style.materials;
  const add = (mid, form = imageForm()) => t.api("POST", `/api/styles/${s.id}/materials/${mid}/images`, form, op);
  const imgs = async () => (await t.api("GET", `/api/styles/${s.id}`, undefined, op)).body;
  const ids = [];
  for (let k = 0; k < 6; k++) ids.push((await add(a.id)).body.image.id);
  const seventh = await add(a.id);
  assert.equal(seventh.status, 400);
  assert.match(seventh.body.error, /物料图最多 6 张/);
  assert.equal((await add(b.id)).status, 200, "另一条物料另算");
  assert.equal((await t.api("POST", `/api/styles/${s.id}/images`, imageForm(), op)).status, 200, "款式图另算");
  assert.deepEqual((await imgs()).materialImages[a.id].map((x) => x.id), ids, "照加的先后排");
  assert.equal((await add("nope")).status, 404);
  const other = await createStyle("MATIMG-2");
  assert.equal((await t.api("POST", `/api/styles/${other.id}/materials/${a.id}/images`, imageForm(), op)).status, 404);
  assert.equal((await add(a.id, imageForm(Buffer.from("not a jpeg at all")))).status, 400);

  assert.equal((await t.api("DELETE", `/api/styles/${s.id}/images/${ids[2]}`, undefined, op)).status, 200);
  const left = await imgs();
  assert.deepEqual(left.materialImages[a.id].map((x) => x.id), ids.filter((_, i) => i !== 2));
  assert.deepEqual([left.materialImages[b.id].length, left.images.length], [1, 1]);
  assert.equal((await t.api("DELETE", `/api/styles/${s.id}/images/${ids[2]}`, undefined, op)).status, 200, "别的设备上已经删了的，再删不报错");
  assert.equal((await t.api("DELETE", `/api/styles/${other.id}/images/${ids[0]}`, undefined, op)).status, 404, "别的货号的图删不了");
  const log = (await t.api("GET", `/api/styles/${s.id}/log`, undefined, op)).body.log;
  assert.ok(log.some((l) => l.action === "加物料图") && log.some((l) => l.action === "删物料图"));
});

test("款式图小图：有小图给小图，以前传的没有小图给原图；订单页和「接着录」的货号带图片 id（第一张当头像）；复制货号小图也跟着", async () => {
  const s = await createStyle("IMG-2");
  const THUMB = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.alloc(40, 3)]);
  const withThumb = imageForm();
  withThumb.append("thumb", new Blob([THUMB], { type: "image/jpeg" }), "t.jpg");
  const a = (await t.api("POST", `/api/styles/${s.id}/images`, withThumb, op)).body.image;
  const b = (await t.api("POST", `/api/styles/${s.id}/images`, imageForm(), op)).body.image; // 老页面不带小图
  assert.ok((await t.api("GET", `/api/images/${a.id}/thumb`)).body.equals(THUMB));
  assert.ok((await t.api("GET", `/api/images/${a.id}`)).body.equals(JPEG));
  assert.ok((await t.api("GET", `/api/images/${b.id}/thumb`)).body.equals(JPEG));
  assert.equal((await t.api("GET", "/api/images/nope/thumb")).status, 404);
  const bad = imageForm();
  bad.append("thumb", new Blob([Buffer.from("not a jpeg")]), "t.jpg");
  assert.equal((await t.api("POST", `/api/styles/${s.id}/images`, bad, op)).status, 400);

  const listed = (await t.api("GET", `/api/contracts/${contract.id}`, undefined, op)).body.styles.find((x) => x.id === s.id);
  assert.deepEqual(listed.imageIds, [a.id, b.id]);
  const recent = (await t.api("GET", "/api/recent", undefined, op)).body.styles.find((x) => x.id === s.id);
  assert.deepEqual(recent.imageIds, [a.id, b.id]);

  const copy = (await t.api("POST", `/api/styles/${s.id}/copy`, {}, op)).body.style;
  const [ca] = (await t.api("GET", `/api/styles/${copy.id}`, undefined, op)).body.images;
  assert.ok((await t.api("GET", `/api/images/${ca.id}/thumb`)).body.equals(THUMB));
});

test("按尺码订货：包装、印绣花按全部 / 胶袋订单也能勾，存读一致；规格单位单独存；工费、面料勾了也不算", async () => {
  const s = await createStyle("ZIP-2");
  const doc = { ...withRealPackings(FIXTURES[0].build()), artNo: s.artNo };
  const bag = doc.materials.findIndex((m) => m.kind === "packing" && m.basis === "bag");
  const print = doc.materials.findIndex((m) => m.kind === "print" && m.basis !== "color");
  const labor = doc.materials.findIndex((m) => m.kind === "labor");
  const fabric = doc.materials.findIndex((m) => m.kind === "fabric");
  const zip = doc.materials.findIndex((m) => m.bySize);
  for (const i of [bag, print, labor, fabric]) doc.materials[i].bySize = true;
  Object.assign(doc.materials[zip], { sizeSpecs: { XS: "50", S: "52" }, sizeSpecUnit: " cm " });
  const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = r.body.style.materials;
  assert.deepEqual([got[bag].bySize, got[print].bySize, got[labor].bySize, got[fabric].bySize], [true, true, false, false]);
  assert.deepEqual([got[zip].sizeSpecs, got[zip].sizeSpecUnit], [{ XS: "50", S: "52" }, "cm"]);
  for (const i of [bag, print]) {
    const l = r.body.computed.materials[i].lines[0];
    assertClose(doc.sizes.reduce((t, size) => t + l.bySize[size], 0), l.orderMat, `${got[i].label} 各码合计 = 订料数`);
  }
  assert.equal(r.body.computed.materials[labor].lines[0].bySize, null);
  doc.materials[zip].sizeSpecUnit = "x".repeat(11);
  assert.equal((await t.api("PUT", `/api/styles/${s.id}`, { doc, version: r.body.style.version }, op)).status, 400);
});
