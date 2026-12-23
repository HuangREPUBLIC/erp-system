"use strict";
// 采购合同（跨货号勾物料行、导出）、码型设置、录入下拉提示、导入模板。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ExcelJS = require("exceljs");
const { startApp, OPERATOR } = require("./helpers/app");
const { assertClose } = require("./helpers/expected");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { gsmRange } = require("../server/sheets/po-sheet");
const { nextNos } = require("../server/services/purchase-orders.service");

let t, op, contract, styles;

before(async () => {
  t = await startApp();
  op = await t.login(OPERATOR);
  contract = (await t.api("POST", "/api/contracts", { contractNo: "SS2027春夏订单", salesperson: "李婧" }, op)).body.contract;
  const packings = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  styles = [];
  for (const f of FIXTURES) {
    const doc = f.build();
    const s = (await t.api("POST", `/api/contracts/${contract.id}/styles`, { artNo: doc.artNo }, op)).body.style;
    doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
    for (const m of doc.materials) for (const l of m.lines) if (l.extraFee < 0) l.extraFee = null; // 老表里那笔负数手动存不了
    const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    styles.push(r.body.style);
  }
});
after(async () => { await t.stop(); });

const readBook = async (buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer); return wb; };
const getStyle = async (id) => (await t.api("GET", `/api/styles/${id}`, undefined, op)).body;

test("小工具：克重区间从名称里取；各类下一个合同号 = 这个前缀最大号 + 1（补 3 位，不分大小写，追加单号不算）", () => {
  assert.equal(gsmRange("40s全棉紧塞纺汗布125~130G", 126), "125-130G");
  assert.equal(gsmRange("CVC棉毛195~205G", 200), "195-205G");
  assert.equal(gsmRange("全棉汗布", 180), "180G");
  assert.deepEqual(nextNos(["ML001", "ml009", "ML010A", "CFL002", "XY1", "FL004"]), { fabric: "ML010", sewing: "CFL003", packing: "BFL001", print: "XY002" });
  assert.deepEqual(nextNos([]), { fabric: "ML001", sewing: "CFL001", packing: "BFL001", print: "XY001" });
  assert.equal(nextNos(["ML999"]).fabric, "ML1000");
});

let order;
test("新建采购合同：这个供应商还没进采购合同的物料行自动勾上，动到的货号版本号 +1", async () => {
  const list = (await t.api("GET", `/api/contracts/${contract.id}/purchase-orders`, undefined, op)).body;
  const fr = list.suppliers.find((x) => x.supplier === "惠民富荣");
  assert.deepEqual([fr.open, fr.total], [6, 6], "FA10130 三条面料 × 2 色");

  const before = await getStyle(styles[0].id);
  const r = await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML026" }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  order = r.body.order;
  assert.equal(order.owner, "李婧");
  assert.match(order.orderDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(order.quality, /要求（一）/);
  assert.match(order.testNote, /Ecotoxical test RISK \| LIMIT/, "检测指标默认照模板");

  const after = await getStyle(styles[0].id);
  assert.equal(after.style.version, before.style.version + 1);
  const fabricLines = after.style.materials.filter((m) => m.kind === "fabric").flatMap((m) => m.lines);
  assert.ok(fabricLines.every((l) => l.poId === order.id));
  assert.equal(after.poNos[order.id], "ML026");
  assert.ok((await getStyle(styles[1].id)).style.materials.every((m) => m.lines.every((l) => !l.poId)), "别的供应商不动");

  const dup = await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "惠民富荣", poNo: "ML026" }, op);
  assert.equal(dup.status, 400);
});

test("货号页还拿着旧版本号保存会提示刷新，不会把采购合同盖掉；保存时挂了别的合同的采购合同当没挂", async () => {
  const stale = await t.api("PUT", `/api/styles/${styles[0].id}`, { doc: styles[0], version: styles[0].version }, op);
  assert.equal(stale.status, 409);

  const cur = (await getStyle(styles[1].id)).style;
  cur.materials[0].lines[0].poId = order.id; // 采购合同属于这个合同，可以
  cur.materials[1].lines[0].poId = "not-a-real-po";
  const r = await t.api("PUT", `/api/styles/${styles[1].id}`, { doc: cur, version: cur.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.style.materials[0].lines[0].poId, order.id);
  assert.equal(r.body.style.materials[1].lines[0].poId, null);
});

test("部署前开着的旧页面保存时不带 poId：采购合同照库里的留着", async () => {
  const cur = (await getStyle(styles[0].id)).style;
  const linked = cur.materials[0].lines[0].poId;
  assert.ok(linked);
  // 旧代码的页面：物料 id 是很久以前的（旧代码每次保存都换 id）、物料行没有 poId
  const legacy = structuredClone(cur);
  for (const m of legacy.materials) { m.id = `old-${m.seq}`; for (const l of m.lines) delete l.poId; }
  const r = await t.api("PUT", `/api/styles/${styles[0].id}`, { doc: legacy, version: cur.version }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.style.materials[0].lines[0].poId, linked);
  assert.deepEqual(r.body.style.materials.map((m) => m.lines.map((l) => l.poId)), cur.materials.map((m) => m.lines.map((l) => l.poId)));
});

test("采购合同页：改抬头、取消勾选（只改勾了 / 取消的那几行）", async () => {
  const view = (await t.api("GET", `/api/purchase-orders/${order.id}`, undefined, op)).body;
  assert.ok(view.lines.length >= 12, "合同里全部可采购的物料行（工费除外）");
  assert.ok(view.lines.every((l) => l.kind !== "labor"));
  const mine = view.lines.filter((l) => l.poId === order.id);
  assert.equal(mine.length, 7);
  const keep = mine.slice(0, 2).map((l) => l.key);
  const r = await t.api("PUT", `/api/purchase-orders/${order.id}`, {
    contact: "刘经理", delivery: "2026-10-25", orderDate: "2026-09-26", drop: mine.slice(2).map((l) => l.key),
  }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.order.contact, "刘经理");
  assert.deepEqual(r.body.lines.filter((l) => l.poId === order.id).map((l) => l.key).sort(), [...keep].sort());

  const bad = await t.api("PUT", `/api/purchase-orders/${order.id}`, { delivery: "10月25日" }, op);
  assert.equal(bad.status, 400);
});

test("导出采购订单：抬头、明细、合计、交期、落款照模板；整合同导出也带上", async () => {
  const r = await t.api("GET", `/api/purchase-orders/${order.id}/export`, undefined, op);
  assert.equal(r.status, 200);
  assert.match(decodeURIComponent(r.headers.get("content-disposition")), /SS2027春夏订单-采购订单-ML026-\d{8}-\d{6}\.xlsx/);
  const ws = (await readBook(r.body)).worksheets[0];
  assert.equal(ws.name, "采购订单-ML026");
  assert.equal(ws.getCell("A2").value, "SS2027春夏 面料采购订单");
  assert.equal(ws.getCell("A3").value, "面料厂：惠民富荣");
  assert.equal(ws.getCell("A4").value, null, "只留订单负责人，抬头不写负责人");
  assert.equal(ws.getCell("K4").value, "采SS2027春夏ML026", "采购合同号 = 采 + 季节 + 合同号");
  assert.deepEqual(ws.getRow(6).values.slice(1), ["物料名称", "有效门幅", "克重区间", "色系", "颜色", "应用款式", "发往工厂", "单位", "物料单价", "订料数", "订料金额", "附加费用", "总金额"]);
  assert.equal(ws.getCell("A7").value, "CVC棉毛195~205G");
  assert.equal(ws.getCell("B7").value, 1.9);
  assert.equal(ws.getCell("C7").value, "195-205G");
  assert.equal(ws.getCell("F7").value, "FA10130");
  assert.equal(ws.getCell("G7").value, "惠民惠锦");
  assert.equal(ws.getCell("F9").value, "合计---");
  const qty = ws.getCell("J7").value + ws.getCell("J8").value;
  assert.ok(Math.abs(ws.getCell("J9").value - qty) < 1e-9);
  assert.ok(Math.abs(ws.getCell("K7").value - ws.getCell("J7").value * ws.getCell("I7").value) < 1e-9, "订料金额不含附加费用");
  assert.ok(Math.abs(ws.getCell("M7").value - ws.getCell("K7").value - ws.getCell("L7").value) < 1e-9, "每行总金额 = 订料金额 + 附加费用");
  assert.ok(Math.abs(ws.getCell("M9").value - ws.getCell("K9").value - ws.getCell("L9").value) < 1e-9, "合计的总金额");
  assert.equal(ws.getCell("A11").value, "交期要求：2026年10月25日前到厂。");
  const texts = [];
  ws.eachRow((row) => row.eachCell((c) => { if (typeof c.value === "string") texts.push(c.value); }));
  assert.ok(texts.includes("订单负责人：李婧"));
  assert.ok(texts.includes("落单日期：2026.9.26"));
  assert.ok(texts.some((x) => x.startsWith("印花注意")));
  assert.ok(texts.some((x) => x.startsWith("***交期延误违约条款")));

  const all = await t.api("GET", `/api/contracts/${contract.id}/export`, undefined, op);
  const wb = await readBook(all.body);
  assert.ok(wb.getWorksheet("采购订单-ML026"));
  const master = wb.getWorksheet("物料明细总表");
  assert.equal(master.getCell("K12").value, "ML026", "总表「采购合同号」列取采购合同编号");

  // 检测指标也能改：带 | 的行排成表格，第一行当表头
  const edited = await t.api("PUT", `/api/purchase-orders/${order.id}`, { testNote: "1、甲醛要求：\n项目 | 限量 | 说明\n甲醛 | 20ppm | 一百万分之二十\n2、其他按国标" }, op);
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const ws2 = (await readBook((await t.api("GET", `/api/purchase-orders/${order.id}/export`, undefined, op)).body)).worksheets[0];
  const at = (text) => {
    let hit = null;
    ws2.eachRow((row, r) => row.eachCell((c, col) => {
      if (!hit && c.value === text && (!c.isMerged || c.master.address === c.address)) hit = [r, col];
    }));
    return hit;
  };
  const [hr, hc] = at("项目");
  assert.equal(hc, 8);
  assert.equal(ws2.getCell(hr, 11).value, "限量");
  assert.equal(ws2.getCell(hr + 1, 8).value, "甲醛");
  assert.equal(ws2.getCell(hr + 1, 12).value, "一百万分之二十");
  assert.ok(ws2.getCell(hr, 8).font.bold && !ws2.getCell(hr + 1, 8).font.bold, "第一行是表头");
  assert.ok(at("2、其他按国标"));
  assert.equal(at("Ecotoxical test RISK"), null, "原来的默认表格不再出现");

  const sheet = (await t.api("GET", `/api/purchase-orders/${order.id}/sheet`, undefined, op)).body;
  assert.equal(sheet.sheets[0].name, "采购订单-ML026");
  assert.ok(sheet.styles.p_head);
});

test("导出时同一货号同料同色（只是部位不同）合成一行，数量金额相加", async () => {
  const view = (await t.api("GET", `/api/purchase-orders/${order.id}`, undefined, op)).body;
  // FA10130 上衣、裤绳两条都是 CVC棉毛195~205G，每色各一行 → 4 行物料，导出合成 2 行
  const plain = view.lines.filter((l) => l.styleId === styles[0].id && l.name === "CVC棉毛195~205G");
  assert.equal(plain.length, 4);
  const others = view.lines.filter((l) => l.poId === order.id && !plain.includes(l));
  const r = await t.api("PUT", `/api/purchase-orders/${order.id}`, { add: plain.map((l) => l.key), drop: others.map((l) => l.key) }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ws = (await readBook((await t.api("GET", `/api/purchase-orders/${order.id}/export`, undefined, op)).body)).worksheets[0];
  assert.equal(ws.getCell("F9").value, "合计---", "两行明细 + 合计");
  const byColor = {};
  for (const l of plain) byColor[l.color] = (byColor[l.color] || 0) + l.orderMat;
  for (const row of [7, 8]) assertNear(ws.getCell(`J${row}`).value, byColor[ws.getCell(`E${row}`).value]);
});

const assertNear = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("开着的采购合同页只改抬头时不动勾选；别处挪走的行、已经不存在的行都不会被拉回来", async () => {
  const view = (await t.api("GET", `/api/purchase-orders/${order.id}`, undefined, op)).body;
  const mine = view.lines.filter((l) => l.poId === order.id).map((l) => l.key);
  // 另一张采购合同把其中一行挪走
  const other = (await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "别的厂", poNo: "ML900" }, op)).body.order;
  assert.equal((await t.api("PUT", `/api/purchase-orders/${other.id}`, { add: [mine[0]] }, op)).status, 200);
  // 这页还以为那行在自己名下：只改负责人，或者发一个已经不存在的行
  const r = await t.api("PUT", `/api/purchase-orders/${order.id}`, { contact: "王经理", drop: ["gone:1"], add: ["gone:2"] }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const now = r.body.lines.filter((l) => l.poId === order.id).map((l) => l.key);
  assert.deepEqual(now.sort(), mine.slice(1).sort());
  assert.equal(r.body.lines.find((l) => l.key === mine[0]).poId, other.id);
  // 取消只摘本来在这张里的：别的采购合同里的行不受影响
  await t.api("PUT", `/api/purchase-orders/${order.id}`, { drop: [mine[0]] }, op);
  assert.equal((await t.api("GET", `/api/purchase-orders/${other.id}`, undefined, op)).body.lines.find((l) => l.key === mine[0]).poId, other.id);
  await t.api("DELETE", `/api/purchase-orders/${other.id}`, undefined, op);
  await t.api("PUT", `/api/purchase-orders/${order.id}`, { add: [mine[0]] }, op);
});

test("复制货号不带采购合同；删掉采购合同，物料行自动摘掉", async () => {
  const copy = (await t.api("POST", `/api/styles/${styles[0].id}/copy`, {}, op)).body.style;
  assert.ok(copy.materials.every((m) => m.lines.every((l) => !l.poId)));

  assert.equal((await t.api("DELETE", `/api/purchase-orders/${order.id}`, undefined, op)).status, 200);
  const s = (await getStyle(styles[0].id)).style;
  assert.ok(s.materials.every((m) => m.lines.every((l) => !l.poId)));
  assert.equal((await t.api("GET", `/api/purchase-orders/${order.id}`, undefined, op)).status, 404);
});

test("码型谁都能改：加尺码、删尺码；重名不让存", async () => {
  const cur = (await t.api("GET", "/api/lookups", undefined, op)).body;
  assert.equal(cur.sizeGroups[0].name, "普码");
  const groups = cur.sizeGroups.map((g) => ({ ...g }));
  groups[0].sizes = [...groups[0].sizes.filter((s) => s !== "XXS"), "XXXL"];
  const r = await t.api("PUT", "/api/settings/size-groups", { sizeGroups: groups }, op);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const again = (await t.api("GET", "/api/lookups", undefined, op)).body.sizeGroups[0].sizes;
  assert.ok(again.includes("XXXL") && !again.includes("XXS"));

  const dup = groups.map((g) => ({ ...g }));
  dup[1].sizes = [...dup[1].sizes, "M"];
  assert.equal((await t.api("PUT", "/api/settings/size-groups", { sizeGroups: dup }, op)).status, 400);
});

test("下拉提示：录过的单位、面料名称、供应商、颜色、成分都能选", async () => {
  const { suggest } = (await t.api("GET", "/api/lookups", undefined, op)).body;
  assert.ok(suggest.unit.includes("公斤") && suggest.unit.includes("码"));
  assert.ok(suggest["name.fabric"].includes("CVC棉毛195~205G"));
  assert.ok(!suggest["name.fabric"].includes("UNITO尺码标"), "面料名称里不混辅料");
  assert.ok(suggest["label.sewing"].includes("主标"));
  assert.ok(suggest["color.fabric"].includes("341#奶茶"));
  assert.ok(suggest.supplier.includes("惠民富荣"));
  assert.ok(suggest.composition.includes("80%COTONE 20%POLIESTERE"));
  assert.ok(suggest.colorName.includes("BEIGE"));
  assert.ok(suggest.shade.includes("中") && suggest.shade.includes("深"));
});

test("下拉里删掉一个值：谁都能删，只是不再列出，货号里的不动；手打一次又回来", async () => {
  const lookups = async () => (await t.api("GET", "/api/lookups", undefined, op)).body;
  const hide = (key, value, hidden = true) => t.api("PUT", "/api/lookups/hidden", { key, value, hidden }, op);
  assert.equal((await hide("colorName", "BEIGE")).status, 200);
  assert.equal((await hide("unit", "公斤")).status, 200, "自带的单位也能删");
  let r = await lookups();
  assert.ok(!r.suggest.colorName.includes("BEIGE") && !r.suggest.unit.includes("公斤"));
  assert.deepEqual(r.hidden.colorName, ["BEIGE"]);
  const style = (await getStyle(styles[0].id)).style;
  assert.ok(style.colors.some((c) => c.name === "BEIGE"), "货号里的颜色还在");

  assert.equal((await hide("colorName", "BEIGE", false)).status, 200);
  await hide("unit", "公斤", false);
  r = await lookups();
  assert.ok(r.suggest.colorName.includes("BEIGE") && r.suggest.unit.includes("公斤"));
  assert.equal(r.hidden.colorName, undefined);

  assert.equal((await hide("没有这个", "x")).status, 400);
  assert.equal((await hide("colorName", "  ")).status, 400);
  assert.equal((await hide("colorName", "下拉里没有的颜色")).status, 200);
  assert.equal((await lookups()).hidden.colorName, undefined, "下拉里没有的值不记");
});

test("基础信息：录过的颜色、面料、辅料、工厂自动在里面；手动加、改名、删；删了下拉也不列，手打一次又回来", async () => {
  const get = async (type) => (await t.api("GET", `/api/masters/${type}`, undefined, op)).body.rows;
  const put = (type, body) => t.api("PUT", `/api/masters/${type}`, body, op);
  const del = (type, body) => t.api("DELETE", `/api/masters/${type}`, body, op);
  const lookups = async () => (await t.api("GET", "/api/lookups", undefined, op)).body;
  const CVC = "CVC棉毛195~205G";

  assert.ok((await get("color")).find((r) => r.name === "341#奶茶").kinds.includes("fabric"));
  assert.ok((await get("colorName")).some((r) => r.name === "BEIGE"));
  assert.deepEqual((await get("fabric")).filter((r) => r.name === CVC), [{ name: CVC }], "面料只有名称，同名一行");
  let lk = await lookups();
  const sew = lk.suggest["name.sewing"][0], pack = lk.suggest["name.packing"][0];
  const trims = await get("trim");
  assert.ok(trims.find((r) => r.name === sew).kinds.includes("sewing"), "辅料 = 车缝 + 包装，标出是哪类");
  assert.ok(trims.find((r) => r.name === pack).kinds.includes("packing"));
  const factories = await get("factory");
  assert.deepEqual(factories.find((r) => r.name === "惠民富荣").types, ["面料厂"]);
  assert.deepEqual(factories.find((r) => r.name === "惠民惠锦").types, ["服装工厂"], "服装工厂、工费算服装工厂");
  assert.deepEqual(factories.find((r) => r.name === "雄县三彩").types, ["辅料厂"]);

  assert.equal((await put("color", { name: "999#测试蓝" })).status, 200);
  assert.equal((await put("color", { name: "999#测试蓝" })).status, 400, "重名不让加");
  assert.equal((await put("fabric", { name: "测试面料" })).status, 200);
  assert.equal((await put("fabric", { name: "  " })).status, 400);
  assert.equal((await put("trim", { name: "测试拉链" })).status, 200);
  assert.equal((await put("factory", { name: "测试服装工厂", types: ["服装工厂", "乱写的"] })).status, 200);
  lk = await lookups();
  assert.ok(lk.suggest["color.sewing"].includes("999#测试蓝"), "手动加的物料颜色每类物料都能挑");
  assert.ok(lk.suggest["name.fabric"].includes("测试面料"));
  assert.ok(lk.suggest["name.sewing"].includes("测试拉链") && lk.suggest["name.packing"].includes("测试拉链"), "手动加的辅料车缝、包装都能挑");
  assert.ok(lk.suggest.factory.includes("测试服装工厂") && lk.suggest.supplier.includes("测试服装工厂"));
  assert.ok(!lk.suggest["supplier.fabric"].includes("测试服装工厂"), "服装工厂不进面料供应商下拉");
  assert.deepEqual((await get("factory")).find((r) => r.name === "测试服装工厂").types, ["服装工厂"]);
  // 录过的工厂去掉一个类型：那类供应商下拉里不再列，别的不动
  assert.equal((await put("factory", { name: "惠民晨瑶", types: ["辅料厂"], from: { name: "惠民晨瑶" } })).status, 200);
  lk = await lookups();
  assert.ok(!lk.suggest["supplier.fabric"].includes("惠民晨瑶") && lk.suggest["supplier.sewing"].includes("惠民晨瑶") && lk.suggest.supplier.includes("惠民晨瑶"));
  assert.deepEqual((await get("factory")).find((r) => r.name === "惠民晨瑶").types, ["辅料厂"]);

  // 改名：老名字不再列出，货号里的不动
  assert.equal((await put("colorName", { name: "BEIGE NEW", from: { name: "BEIGE" } })).status, 200);
  const names = (await get("colorName")).map((r) => r.name);
  assert.ok(names.includes("BEIGE NEW") && !names.includes("BEIGE"));
  assert.ok((await getStyle(styles[0].id)).style.colors.some((c) => c.name === "BEIGE"), "货号里的颜色不动");

  // 删面料：下拉里不列；删辅料：车缝、包装下拉都不列
  assert.equal((await del("fabric", { name: CVC })).status, 200);
  assert.ok(!(await lookups()).suggest["name.fabric"].includes(CVC));
  assert.ok(!(await get("fabric")).some((r) => r.name === CVC));
  await del("trim", { name: sew });
  lk = await lookups();
  assert.ok(!lk.suggest["name.sewing"].includes(sew) && !lk.suggest["name.packing"].includes(sew));

  // 删工厂：所有供应商、排产工厂下拉都不列；在哪个下拉里手打回来都整个回来
  await del("factory", { name: "惠民富荣" });
  lk = await lookups();
  assert.ok(!lk.suggest.supplier.includes("惠民富荣") && !lk.suggest["supplier.fabric"].includes("惠民富荣"));
  await t.api("PUT", "/api/lookups/hidden", { key: "supplier.fabric", value: "惠民富荣", hidden: false }, op);
  assert.ok((await lookups()).suggest.supplier.includes("惠民富荣"));
  assert.ok((await get("factory")).some((r) => r.name === "惠民富荣"));
  await t.api("PUT", "/api/lookups/hidden", { key: "name.fabric", value: CVC, hidden: false }, op);
  assert.ok((await get("fabric")).some((r) => r.name === CVC), "手打面料名回来，面料管理里也回来");
  await t.api("PUT", "/api/lookups/hidden", { key: "name.sewing", value: sew, hidden: false }, op);
  assert.ok((await get("trim")).some((r) => r.name === sew));

  // 只在基础信息里加的，下拉里点 × 也删得掉
  assert.equal((await t.api("PUT", "/api/lookups/hidden", { key: "color.fabric", value: "999#测试蓝", hidden: true }, op)).status, 200);
  assert.ok(!(await lookups()).suggest["color.fabric"].includes("999#测试蓝"));

  assert.equal((await t.api("GET", "/api/masters/nope", undefined, op)).status, 400);
  assert.equal((await t.api("GET", "/api/masters/constructor", undefined, op)).status, 400);
  await del("colorName", { name: "BEIGE NEW" });
  await t.api("PUT", "/api/lookups/hidden", { key: "colorName", value: "BEIGE", hidden: false }, op);
  assert.ok((await lookups()).suggest.colorName.includes("BEIGE"));
});

test("导入老表：每行写的采购合同号变成采购合同，物料行挂上", async () => {
  const MINI = fs.readFileSync(path.join(__dirname, "fixtures", "fw2728-mini.xlsx"));
  const form = new FormData();
  form.append("file", new Blob([MINI]), "FW2728.xlsx");
  const pv = (await t.api("POST", "/api/import/preview", form, op)).body;
  const cm = await t.api("POST", "/api/import/commit", { token: pv.token, contractNo: "FW2728-PO" }, op);
  assert.equal(cm.status, 200, JSON.stringify(cm.body));
  const list = (await t.api("GET", `/api/contracts/${cm.body.contractId}/purchase-orders`, undefined, op)).body;
  assert.deepEqual(list.orders.map((o) => o.poNo).sort(), ["FL004", "FL012", "FL017", "FL022", "ML002", "ML007", "YX004"]);
  const ml007 = list.orders.find((o) => o.poNo === "ML007");
  assert.equal(ml007.supplier, "惠民富荣");
  assert.equal(ml007.lineCount, 6);
});

test("导入模板：能下载；照着填一个货号能导进来", async () => {
  const r = await t.api("GET", "/api/import/template", undefined, op);
  assert.equal(r.status, 200);
  const wb = await readBook(r.body);
  const ws = wb.getWorksheet("物料明细总表");
  assert.equal(ws.getCell("J12").value, "面料");
  assert.equal(ws.getCell("R19").value, "VAR.2");
  assert.equal(ws.getCell("J98").value, "胶袋工费");
  assert.equal(ws.getCell("J100").value, "胶袋决算");
  assert.ok(!ws.getColumn("H").hidden && !ws.getColumn("AQ").hidden, "模板所有列都露出来");

  // 照模板填：货号、一个色组、配比、正配目标、一条面料、胶袋工费
  ws.getCell("C2").value = "TPL-1";
  ws.getCell("S8").value = "NERO";
  for (const [col, v] of [["BI", 1], ["BJ", 2], ["BK", 1]]) ws.getCell(`${col}2`).value = v; // S M L 配比
  ws.getCell("R6").value = 400; // 胶袋正配目标
  Object.entries({ P: "全棉汗布180G", O: "惠民晨瑶", K: "ML100", Q: 40, S: "黑", T: 1.8, U: 180, V: 0.6, Y: "公斤" })
    .forEach(([col, v]) => { ws.getCell(`${col}12`).value = v; });
  Object.entries({ O: "惠民惠锦", Q: 11, Y: "套" }).forEach(([col, v]) => { ws.getCell(`${col}98`).value = v; }); // 用量没填
  wb.getWorksheet("面料表").getCell("B3").value = "TPL合同";
  const form = new FormData();
  form.append("file", new Blob([await wb.xlsx.writeBuffer()]), "模板.xlsx");
  const pv = await t.api("POST", "/api/import/preview", form, op);
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.equal(pv.body.contractNo, "TPL合同");
  assert.deepEqual(pv.body.styles.map((s) => [s.artNo, s.total, s.materials]), [["TPL-1", 400, 2]]);
  const cm = await t.api("POST", "/api/import/commit", { token: pv.body.token }, op);
  assert.equal(cm.status, 200, JSON.stringify(cm.body));
  const detail = (await t.api("GET", `/api/contracts/${cm.body.contractId}`, undefined, op)).body;
  const style = (await getStyle(detail.styles[0].id)).style;
  const labor = style.materials.find((m) => m.kind === "labor");
  assert.deepEqual([labor.basis, labor.inBagCost, labor.inBoxCost, labor.netUse], ["bag", true, false, 1], "胶袋工费按胶袋订单、算进胶袋决算，每件 1 份");
  assert.equal(style.sizes.join(","), "S,M,L");
});

test("系统导出的总表再导入：超过 4 个色组的货号不导并提示；标准以外的尺码（XXXL）配比照样导进来", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "RE-IMPORT" }, op)).body.contract;
  const pk = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  const mk = async (artNo, edit) => {
    const doc = FIXTURES[0].build();
    doc.artNo = artNo;
    doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: pk[i].id }));
    edit(doc);
    const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo }, op)).body.style;
    const r = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  await mk("SIX", (d) => {
    d.colors = [1, 2, 3, 4, 5, 6].map((idx) => ({ idx, name: `C${idx}`, ratio: { XS: 1, S: 1 } }));
    d.materials = d.materials.filter((m) => m.basis !== "color");
  });
  await mk("BIG", (d) => { d.sizes = [...d.sizes, "XXXL"]; d.colors[0].ratio.XXXL = 1; });
  await mk("KID", (d) => { // 童码，里面 8 不在标准码里
    d.sizes = ["8", "10", "12"];
    d.colors = d.colors.map((c) => ({ ...c, ratio: { 8: 1, 10: 2, 12: 1 } }));
    d.packings = d.packings.map((p) => ({ ...p, qty: {}, inQty: {} }));
  });
  const file = (await t.api("GET", `/api/contracts/${c.id}/export`, undefined, op)).body;
  const form = new FormData();
  form.append("file", new Blob([file]), "导出.xlsx");
  const pv = await t.api("POST", "/api/import/preview", form, op);
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.deepEqual(pv.body.styles.map((s) => s.artNo), ["BIG", "KID"]);
  assert.ok(pv.body.warnings.some((w) => /SIX/.test(w) && /色组超过 4 个/.test(w)), pv.body.warnings.join("\n"));
  assert.ok(!pv.body.warnings.some((w) => /认不出的尺码/.test(w)), pv.body.warnings.join("\n"));
  const done = await t.api("POST", "/api/import/commit", { token: pv.body.token, contractNo: "RE-IMPORT-2" }, op);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const docOf = async (no) => (await t.api("GET", `/api/styles/${t.db.prepare("SELECT id FROM styles WHERE contract_id = ? AND art_no = ?").get(done.body.contractId, no).id}`, undefined, op)).body.style;
  const doc = await docOf("BIG");
  assert.ok(doc.sizes.includes("XXXL"));
  assert.equal(doc.colors[0].ratio.XXXL, 1);
  assert.deepEqual((await docOf("KID")).sizes, ["8", "10", "12"], "尺码按大小排，不是标准码在前");
});

test("拉链这类按尺码订的：总表多一行每码规格；采购订单按尺码拆行，规格（数字连单位）紧跟在名称后面", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "ZIP-PO" }, op)).body.contract;
  const pk = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  const doc = FIXTURES[0].build();
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: pk[i].id }));
  const i = doc.materials.findIndex((m) => m.bySize);
  const zip = doc.materials[i];
  zip.sizeSpecs = Object.fromEntries(doc.sizes.map((size, k) => [size, String(50 + 2 * k)]));
  zip.sizeSpecUnit = "cm";
  const spec = (size) => `${zip.sizeSpecs[size]}cm`;
  const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: doc.artNo }, op)).body.style;
  const saved = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const bySize = saved.body.computed.materials[i].lines.map((l) => l.bySize);
  const po = (await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: zip.supplier, poNo: "FL001" }, op)).body.order;

  const ws = (await readBook((await t.api("GET", `/api/purchase-orders/${po.id}/export`, undefined, op)).body)).worksheets[0];
  const rows = [];
  ws.eachRow((row, r) => { const a = ws.getCell(r, 2).value; if (typeof a === "string" && a.startsWith(zip.name)) rows.push(r); }); // 辅料采购订单：物料名称在第 2 列
  assert.deepEqual(rows.map((r) => ws.getCell(r, 2).value), doc.sizes.map((size) => `${zip.name}${spec(size)}`));
  doc.sizes.forEach((size, k) => {
    const want = bySize.reduce((t, b) => t + b[size], 0); // 两个色组同色，合成一行
    assert.ok(Math.abs(ws.getCell(rows[k], 11).value - want) < 1e-9, `${size} 订料数`);
  });

  const master = (await readBook((await t.api("GET", `/api/contracts/${c.id}/export`, undefined, op)).body)).getWorksheet("物料明细总表");
  let specRow = null;
  master.eachRow((row, r) => row.eachCell((cell) => { if (cell.value === `${zip.label}规格`) specRow = r; }));
  assert.ok(specRow, "总表有规格行");
  const texts = master.getRow(specRow).values.filter((v) => typeof v === "string");
  for (const size of doc.sizes) assert.ok(texts.includes(spec(size)), `${size} 规格`);
});

/** 新开一个订单，存一个样本货号（mutate 改样本），返回 { contract, doc, saved } */
async function contractWith(contractNo, mutate = () => {}) {
  const c = (await t.api("POST", "/api/contracts", { contractNo }, op)).body.contract;
  const pk = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  const doc = FIXTURES[0].build();
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: pk[i].id }));
  mutate(doc);
  const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: doc.artNo }, op)).body.style;
  const saved = await t.api("PUT", `/api/styles/${s.id}`, { doc, version: s.version }, op);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return { contract: c, doc, saved: saved.body };
}

test("合同号在一个季节里不能重（不分大小写），改成这个季节用过的也不行；别的季节可以同号；上线前就重了的老单子不改编号照样能存", async () => {
  const other = (await t.api("POST", "/api/contracts", { contractNo: "FW2829订单" }, op)).body.contract;
  const a = await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "甲厂", poNo: "DUP001" }, op);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const dup = await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "乙厂", poNo: "dup001" }, op);
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /dup001 这个季节已经用过了/);
  const same = await t.api("POST", `/api/contracts/${other.id}/purchase-orders`, { supplier: "乙厂", poNo: "dup001" }, op);
  assert.equal(same.status, 200, "别的季节可以用同一个号");
  const b = (await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "乙厂", poNo: "DUP002" }, op)).body.order;
  assert.equal((await t.api("PUT", `/api/purchase-orders/${b.id}`, { poNo: "Dup001" }, op)).status, 400);
  assert.equal((await t.api("PUT", `/api/purchase-orders/${b.id}`, { poNo: "DUP002", delivery: "2027-01-05" }, op)).status, 200);

  t.db.prepare("UPDATE purchase_orders SET po_no = 'Dup001' WHERE id = ?").run(b.id); // 上线前就重了的（只差大小写）
  const keep = await t.api("PUT", `/api/purchase-orders/${b.id}`, { poNo: "Dup001", delivery: "2027-01-06" }, op);
  assert.equal(keep.status, 200, JSON.stringify(keep.body));
  assert.equal(keep.body.order.delivery, "2027-01-06");
});

test("物料页默认合同号：每个季节各自从 001 起，按前缀接着这个季节最大的号", async () => {
  const other = (await t.api("POST", "/api/contracts", { contractNo: "NX订单" }, op)).body.contract;
  const nos = async (c) => (await t.api("GET", `/api/contracts/${c.id}/open-lines`, undefined, op)).body.nextNos;
  assert.deepEqual(await nos(other), { fabric: "ML001", sewing: "CFL001", packing: "BFL001", print: "XY001" }, "新季节从 001 起");
  assert.equal((await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "甲厂", poNo: "ML030" }, op)).status, 200);
  assert.equal((await nos(contract)).fabric, "ML031");
  assert.equal((await nos(other)).fabric, "ML001", "别的季节的号不算");
  assert.equal((await t.api("GET", "/api/contracts/nope/open-lines", undefined, op)).status, 404);
});

test("按尺码订的没填规格：采购订单页每码都列出来（按尺码展开看），导出按码拆行，名称后面直接跟尺码", async () => {
  let zip;
  const { contract: c, doc } = await contractWith("ZIP-NOSPEC", (d) => { zip = d.materials.find((m) => m.bySize); zip.sizeSpecs = {}; });
  const po = (await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: zip.supplier, poNo: "ZNS001" }, op)).body.order;
  const page = (await t.api("GET", `/api/purchase-orders/${po.id}`, undefined, op)).body;
  const mine = page.lines.filter((l) => l.poId === po.id && l.name === zip.name);
  assert.ok(mine.length);
  for (const l of mine) {
    assert.deepEqual(l.bySize.map(([size, spec]) => [size, spec]), doc.sizes.map((size) => [size, ""]));
    assertClose(l.bySize.reduce((t2, [, , q]) => t2 + q, 0), l.orderMat, "各码合计 = 订料数");
  }
  const ws = (await readBook((await t.api("GET", `/api/purchase-orders/${po.id}/export`, undefined, op)).body)).worksheets[0];
  const names = [];
  ws.eachRow((row, r) => { const v = ws.getCell(r, 2).value; if (typeof v === "string" && v.startsWith(zip.name)) names.push(v); });
  const used = doc.sizes.filter((size) => mine.some((l) => l.bySize.find(([s2]) => s2 === size)[2] > 0));
  assert.deepEqual(names, used.map((size) => `${zip.name}${size}`));
});

test("按胶袋订单按尺码订的：总表另起一行，AN 写「胶袋订单」，各码数量合计 = 订料数", async () => {
  let i;
  const { contract: c, doc, saved } = await contractWith("BAG-SIZE", (d) => {
    i = d.materials.findIndex((m) => m.kind === "packing" && m.basis === "bag");
    d.materials[i].bySize = true;
  });
  const m = doc.materials[i];
  const line = saved.computed.materials[i].lines[0];
  const master = (await readBook((await t.api("GET", `/api/contracts/${c.id}/export`, undefined, op)).body)).getWorksheet("物料明细总表");
  let hit = null;
  master.eachRow((row) => { if (row.getCell("AN").value === "胶袋订单" && row.getCell("AO").value === (m.label || m.name)) hit = row; });
  assert.ok(hit, "总表有这一行");
  assertClose(hit.getCell("BR").value, line.orderMat, "合计");
  assertClose(hit.getCell("BH").value, line.bySize.XS, "XS");
});

test("导入老表：同一季节里同号（不分大小写）的挂到一起；别的季节用过的号照样建", async () => {
  const MINI = fs.readFileSync(path.join(__dirname, "fixtures", "fw2728-mini.xlsx"));
  const c = (await t.api("POST", "/api/contracts", { contractNo: "CASE-PO" }, op)).body.contract;
  const legacy = (await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: "青岛华彩飞扬", poNo: "TMP-CASE" }, op)).body.order;
  t.db.prepare("UPDATE purchase_orders SET po_no = 'fl004' WHERE id = ?").run(legacy.id); // 上线前就有的小写老编号
  const form = new FormData();
  form.append("file", new Blob([MINI]), "FW2728.xlsx");
  const pv = (await t.api("POST", "/api/import/preview", form, op)).body;
  const cm = await t.api("POST", "/api/import/commit", { token: pv.token, contractNo: "CASE-PO" }, op);
  assert.equal(cm.status, 200, JSON.stringify(cm.body));
  const list = (await t.api("GET", `/api/contracts/${c.id}/purchase-orders`, undefined, op)).body;
  assert.deepEqual(list.orders.map((o) => o.poNo).sort(), ["FL012", "FL017", "FL022", "ML002", "ML007", "YX004", "fl004"], "FW2728-PO 用过的号这个季节照样建");
  assert.ok(list.orders.find((o) => o.poNo === "fl004").lineCount > 0, "FL004 的物料挂到了 fl004");
  assert.equal(cm.body.warnings.filter((w) => /已经用过了/.test(w)).length, 0, cm.body.warnings.join("\n"));
});

test("按尺码订的单耗还没填（各码都是 0）：导出照样一行，附加费用不丢", async () => {
  let zip;
  const { contract: c } = await contractWith("ZIP-ZERO", (d) => {
    zip = d.materials.find((m) => m.bySize);
    zip.netUse = null;
    zip.lines[0].batches = [{ date: "", bolts: null, picked: null, extraFee: 50 }];
  });
  const po = (await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: zip.supplier, poNo: "ZZ001" }, op)).body.order;
  const ws = (await readBook((await t.api("GET", `/api/purchase-orders/${po.id}/export`, undefined, op)).body)).worksheets[0];
  const rows = [];
  ws.eachRow((row, r) => { if (ws.getCell(r, 2).value === zip.name) rows.push(r); });
  assert.equal(rows.length, 1, "两个色组同色合成一行");
  assert.equal(ws.getCell(rows[0], 10).value, 50, "附加费用");
  assert.equal(ws.getCell(rows[0], 12).value, 50, "订料金额含附加费用");
});

test("按尺码拆的行按尺码顺序排：第一个色组没有 XS、第二个有，XS 还是排最前", async () => {
  let zip;
  const { contract: c, doc } = await contractWith("ZIP-ORDER", (d) => {
    zip = d.materials.find((m) => m.bySize);
    zip.sizeSpecs = {};
    d.colors[0].ratio.XS = 0;
    for (const p of d.packings) if (p.qty && p.qty[1]) p.qty[1].XS = 0;
  });
  const po = (await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: zip.supplier, poNo: "ZO001" }, op)).body.order;
  const page = (await t.api("GET", `/api/purchase-orders/${po.id}`, undefined, op)).body;
  const [first, second] = page.lines.filter((l) => l.poId === po.id && l.name === zip.name);
  assert.equal(first.bySize[0][2], 0, "第一个色组 XS 是 0");
  assert.ok(second.bySize[0][2] > 0, "第二个色组 XS 有数");
  const ws = (await readBook((await t.api("GET", `/api/purchase-orders/${po.id}/export`, undefined, op)).body)).worksheets[0];
  const names = [];
  ws.eachRow((row, r) => { const v = ws.getCell(r, 2).value; if (typeof v === "string" && v.startsWith(zip.name)) names.push(v); });
  assert.deepEqual(names, doc.sizes.map((size) => `${zip.name}${size}`));
});
