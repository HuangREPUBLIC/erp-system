"use strict";
// 面料素色 / 印花（v10 迁移、存读、颜色词库、本季节印花颜色）、货号页的已采购、批量添加的使用部位、删基础信息不动货号和订单。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startApp, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { openDb } = require("../server/db/connection");
const { migrate, MIGRATIONS } = require("../server/db/schema");

const PRINT = 2; // 样本 FA10130 第 3 条物料是印花面料（CVC印花棉毛…）

let t, op, packings;
before(async () => {
  t = await startApp();
  op = await t.login(OPERATOR);
  packings = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
});
after(async () => { await t.stop(); });

const getStyle = async (id) => (await t.api("GET", `/api/styles/${id}`, undefined, op)).body;
const lookups = async () => (await t.api("GET", "/api/lookups", undefined, op)).body.suggest;
const putStyle = (style) => t.api("PUT", `/api/styles/${style.id}`, { doc: style, version: style.version }, op);

async function newContract(contractNo) {
  const r = await t.api("POST", "/api/contracts", { contractNo }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.contract;
}

/** 订单里新建一个货号，存样本 FA10130（change 先改一下样本）；返回保存的结果（跟 GET 一样） */
async function newStyle(contract, artNo, change = () => {}) {
  const s = (await t.api("POST", `/api/contracts/${contract.id}/styles`, { artNo }, op)).body.style;
  const doc = { ...FIXTURES[0].build(), artNo };
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
  change(doc);
  const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

/** 样本的印花面料标成印花，两个色组的颜色换成给的 */
const printed = (c1, c2) => (doc) => {
  doc.materials[PRINT].print = true;
  [c1, c2].forEach((color, i) => { doc.materials[PRINT].lines[i].color = color; });
};

test("v9 → v10：名称带「印花」的面料标成印花（印绣花、辅料不算），有印花面料的货号版本号 +1", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-mig-"));
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 9)) db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 9");
    db.exec(`
      INSERT INTO contracts (id, contract_no, created_at, updated_at) VALUES ('A', 'FW2627', 1, 1);
      INSERT INTO styles (id, contract_id, seq, art_no, version, created_at, updated_at) VALUES ('sA', 'A', 1, 'FA1', 3, 1, 1), ('sB', 'A', 2, 'FA2', 1, 1, 1);
      INSERT INTO materials (id, style_id, seq, kind, name, basis) VALUES
        ('m1', 'sA', 1, 'fabric', 'CVC印花棉毛195~205G', 'color'), ('m2', 'sA', 2, 'fabric', 'CVC棉毛195~205G', 'color'),
        ('m3', 'sB', 1, 'print', '印花加工费', 'all'), ('m4', 'sB', 2, 'sewing', '印花织带', 'color');
    `);
    migrate(db);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, MIGRATIONS.length);
    assert.deepEqual(db.prepare("SELECT id, print FROM materials ORDER BY id").all().map((r) => `${r.id}:${r.print}`), ["m1:1", "m2:0", "m3:0", "m4:0"]);
    assert.deepEqual(db.prepare("SELECT version FROM styles ORDER BY id").all().map((r) => r.version), [4, 1], "开着的老页面保存时提示刷新，不会把印花标记盖掉");
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("素色 / 印花存读一致（只有面料能标印花），复制货号带着，能改回素色", async () => {
  const c = await newContract("PR-RT");
  const { style } = await newStyle(c, "RT-1", (doc) => { doc.materials[PRINT].print = true; doc.materials[3].print = true; });
  const flags = (s) => s.materials.map((m) => m.print);
  assert.deepEqual(flags(style).slice(0, 4), [false, false, true, false], "辅料标了也不算");
  const copy = (await t.api("POST", `/api/styles/${style.id}/copy`, {}, op)).body.style;
  assert.deepEqual(flags(copy), flags(style));
  style.materials[PRINT].print = false;
  const r = await putStyle(style);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await getStyle(style.id)).style.materials[PRINT].print, false);
});

test("颜色词库只取素色面料的颜色：印花面料的颜色不进下拉、不进颜色管理（改回素色又进）", async () => {
  const c = await newContract("PR-SUG");
  const colors = ["SUG奶茶印熊", "SUG白卡其印熊"];
  const { style } = await newStyle(c, "SUG-1", printed(...colors));
  const colorRows = async () => (await t.api("GET", "/api/masters/color", undefined, op)).body.rows.map((r) => r.name);
  let sug = await lookups();
  assert.ok(sug["color.fabric"].includes("341#奶茶"), "素色面料的颜色照列");
  assert.ok(colors.every((x) => !sug["color.fabric"].includes(x)));
  const rows = await colorRows();
  assert.ok(rows.includes("341#奶茶") && colors.every((x) => !rows.includes(x)), "颜色管理里也没有");

  style.materials[PRINT].print = false;
  assert.equal((await putStyle(style)).status, 200);
  sug = await lookups();
  assert.ok(colors.every((x) => sug["color.fabric"].includes(x)));
});

test("货号页带本季节印花面料用过的颜色：用得多的在前；素色、空的、别的季节的不算", async () => {
  const a = await newContract("PR-A");
  const b = await newContract("PR-B");
  const a1 = await newStyle(a, "A-1", printed("A印熊", "A印熊"));
  const a2 = await newStyle(a, "A-2", printed("A印蝴蝶结", "")); // 后存的、只用一次
  const b1 = await newStyle(b, "B-1", printed("B印星星", "B印星星"));
  assert.deepEqual(a2.printColors, ["A印熊", "A印蝴蝶结"], "保存返回的也带");
  assert.deepEqual((await getStyle(a1.style.id)).printColors, ["A印熊", "A印蝴蝶结"]);
  assert.deepEqual((await getStyle(b1.style.id)).printColors, ["B印星星"]);
});

test("已采购：所在采购合同链最后一张锁住了才列，值 = 链上各张锁住的明细相加（按码的每码相加）；保存返回的也一样", async () => {
  const c = await newContract("PR-BOUGHT");
  const s = await newStyle(c, "BO-1");
  assert.deepEqual(s.bought, {});
  const r = await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: "青岛华彩飞扬", poNo: "PRB001" }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const root = r.body.order.id;
  let got = await getStyle(s.style.id);
  assert.deepEqual(got.bought, {}, "没追加过（最后一张实时算）：不列，页面照订料数算");

  const label = got.style.materials.find((m) => m.bySize && m.lines.every((l) => l.poId === root));
  const [k1, k2] = label.lines.map((l) => `${label.id}:${l.colorIdx}`);
  const pos = t.repos.purchaseOrders;
  pos.setFrozen(root, [{ key: k1, orderMat: 10.1, bySize: [["XS", "", 1.1], ["S", "", 9]] }, { key: "别的货号:1", orderMat: 5, bySize: null }]);
  pos.insert({ id: "prb-a", contractId: c.id, poNo: "PRB001A", supplier: "青岛华彩飞扬", contact: "", delivery: "", owner: "", orderDate: "",
    quality: "", printNote: "", testNote: "", baseId: root });
  assert.deepEqual((await getStyle(s.style.id)).bought, {}, "链上最后一张（追加单）还是实时的：不列");

  pos.setFrozen("prb-a", [{ key: k1, orderMat: 0.2, bySize: [["S", "", 0.2]] }]);
  const fabric = got.style.materials[0]; // 面料不按码，也挂到这条链上
  t.repos.materials.setLinePo(fabric.id, 1, root);
  got = await getStyle(s.style.id);
  const onChain = got.style.materials.flatMap((m) => m.lines.filter((l) => l.poId === root).map((l) => `${m.id}:${l.colorIdx}`));
  assert.deepEqual(Object.keys(got.bought).sort(), onChain.sort(), "只列这条链上的物料行");
  assert.deepEqual(got.bought[k1], { qty: 10.3, sizes: { XS: 1.1, S: 9.2, M: 0, L: 0, XL: 0 } }, "按码的每码都列，没买的码是 0");
  assert.deepEqual(got.bought[k2], { qty: 0, sizes: { XS: 0, S: 0, M: 0, L: 0, XL: 0 } }, "在链上、锁住的明细里没有：0");
  assert.deepEqual(got.bought[`${fabric.id}:1`], { qty: 0, sizes: {} }, "不按码的没有每码");
  const put = await putStyle(got.style);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual([put.body.bought, put.body.printColors], [got.bought, got.printColors]);
});

test("批量添加：使用部位按货号填（没填用物料的），印花标记跟着物料；部位太长不让存", async () => {
  const c = await newContract("PR-ADD");
  const list = [await newStyle(c, "ADD-1"), await newStyle(c, "ADD-2"), await newStyle(c, "ADD-3")];
  const material = { kind: "fabric", name: "测试印花布", part: "大身", supplier: "测试布厂", unit: "公斤", basis: "color", print: true, price: 30 };
  const lines = [{ colorIdx: 1, color: "白印红" }];
  const [a, b, d] = list.map((x) => x.style.id);
  const r = await t.api("POST", `/api/contracts/${c.id}/materials`, { material, targets: [
    { styleId: a, part: "袖子", netUse: 0.1, lines },
    { styleId: b, netUse: 0.2, lines },
    { styleId: d, part: "  ", netUse: 0.3, lines },
  ] }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const added = [];
  for (const id of [a, b, d]) added.push((await getStyle(id)).style.materials.at(-1));
  assert.deepEqual(added.map((m) => [m.name, m.part, m.print, m.netUse]),
    [["测试印花布", "袖子", true, 0.1], ["测试印花布", "大身", true, 0.2], ["测试印花布", "大身", true, 0.3]]);
  assert.ok((await getStyle(a)).printColors.includes("白印红"));

  const long = await t.api("POST", `/api/contracts/${c.id}/materials`, { material, targets: [{ styleId: a, part: "部".repeat(201), netUse: 1, lines }] }, op);
  assert.equal(long.status, 400);
  assert.match(long.body.error, /使用部位/);
});

test("导入老表：名称带「印花」的面料算印花（跟迁移一样），颜色进本季节的印花颜色", async () => {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(path.join(__dirname, "fixtures", "fw2728-mini.xlsx"))]), "FW2728.xlsx");
  const pv = await t.api("POST", "/api/import/preview", form, op);
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  const cm = await t.api("POST", "/api/import/commit", { token: pv.body.token }, op);
  assert.equal(cm.status, 200, JSON.stringify(cm.body));
  const [first] = (await t.api("GET", `/api/contracts/${cm.body.contractId}`, undefined, op)).body.styles;
  const got = await getStyle(first.id);
  const fabrics = got.style.materials.filter((m) => m.kind === "fabric");
  assert.deepEqual(fabrics.map((m) => m.print), [false, false, true]);
  assert.ok(fabrics[2].lines.every((l) => got.printColors.includes(l.color)) && !got.printColors.includes("341#奶茶"));
});

// 会把样本里的颜色、面料、工厂从下拉里删掉，放最后
test("删基础信息（物料颜色、色组颜色、面料、辅料、工厂）只是下拉和基础信息里不列，货号、订单、采购合同一律不动", async () => {
  const c = await newContract("PR-DEL");
  const s = await newStyle(c, "DEL-1");
  const po = await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "PRD001" }, op);
  assert.equal(po.status, 200, JSON.stringify(po.body));
  const snapshot = async () => ({
    style: await getStyle(s.style.id),
    contract: (await t.api("GET", `/api/contracts/${c.id}`, undefined, op)).body,
    orders: t.repos.purchaseOrders.listByContract(c.id),
  });
  const before = await snapshot();
  const del = async (type, name) => assert.equal((await t.api("DELETE", `/api/masters/${type}`, { name }, op)).status, 200, `${type} ${name}`);
  await del("color", "341#奶茶");
  await del("colorName", "BEIGE");
  await del("fabric", "CVC棉毛195~205G");
  await del("trim", "UNITO尺码标");
  await del("factory", "惠民富荣");
  const sug = await lookups();
  assert.ok(!sug["color.fabric"].includes("341#奶茶") && !sug.colorName.includes("BEIGE") && !sug["name.fabric"].includes("CVC棉毛195~205G")
    && !sug["name.sewing"].includes("UNITO尺码标") && !sug["supplier.fabric"].includes("惠民富荣"), "下拉里不列了");
  assert.ok(!(await t.api("GET", "/api/masters/color", undefined, op)).body.rows.some((r) => r.name === "341#奶茶"), "基础信息里不列了");
  assert.deepEqual(await snapshot(), before, "货号（版本号也没变）、订单、采购合同一点没动");
});
