"use strict";
// 导出 Excel：读回来跟原表逐格一致。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { startApp, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { buildStyleSheets } = require("../server/sheets");

let t, op, contract;
const ids = {};

before(async () => {
  t = await startApp();
  op = await t.login(OPERATOR);
  contract = (await t.api("POST", "/api/contracts", { contractNo: "FW2728订单", salesperson: "李婧" }, op)).body.contract;
  const packings = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
  // 走导入那条路建货号：FA10131 带着老表里那笔负的附加费用，手动保存不让存
  const opUser = t.repos.users.byPhone(OPERATOR.phone);
  for (const f of FIXTURES) {
    const doc = f.build();
    // 原表订单表 6 种分数都列着，逐格比时全当用到
    doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id, used: true }));
    ids[doc.artNo] = t.services.styles.createFromDoc(contract.id, doc, opUser);
  }
});
after(async () => { await t.stop(); });

/** 读回的工作表包装成 compareSheet 要的样子；合并区域只取左上角那格 */
function asSheet(ws) {
  const cells = [];
  ws.eachRow((row, r) => row.eachCell((c, col) => {
    if (c.isMerged && c.master.address !== c.address) return;
    cells.push({ r, c: col, v: c.value });
  }));
  return {
    get: (r, c) => {
      const cell = ws.getCell(r, c);
      return cell.isMerged && cell.master.address !== cell.address ? null : cell.value;
    },
    cells,
  };
}

async function readBook(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}

/** 导出的表跟表格模型逐格一样（表格模型跟原表的逐格核对在 sheets.test） */
function sameAsGrid(ws, grid, label) {
  const sheet = asSheet(ws);
  const g = grid.toJSON();
  let n = 0;
  for (const c of g.cells) {
    if (c.v === null || c.v === undefined) continue;
    assert.deepEqual(sheet.get(c.r, c.c), c.v, `${label} 第${c.r}行第${c.c}列`);
    n++;
  }
  for (const c of sheet.cells) assert.notEqual(grid.get(c.r, c.c), undefined, `${label} 第${c.r}行第${c.c}列多出「${c.v}」`);
  assert.ok(n > 40, `${label} 只核对了 ${n} 格`);
}

test("单个货号导出业务资料（三张表），跟表格模型逐格一致", async () => {
  for (const { build } of FIXTURES) {
    const artNo = build().artNo;
    const r = await t.api("GET", `/api/styles/${ids[artNo]}/export`, undefined, op);
    assert.equal(r.status, 200);
    assert.match(decodeURIComponent(r.headers.get("content-disposition")), new RegExp(`FW2728订单-${artNo}-业务资料-\\d{8}-\\d{6}\\.xlsx`));
    const wb = await readBook(r.body);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ["面料表", "订单表", "唛头表"]);
    const grids = buildStyleSheets(t.services.styles.context(ids[artNo]));
    grids.forEach((g) => sameAsGrid(wb.getWorksheet(g.name), g, `${artNo} ${g.name}`));
    // 版式：抬头合并、字体
    const a1 = wb.getWorksheet("面料表").getCell("A1");
    assert.ok(a1.isMerged);
    assert.equal(a1.font.name, "微软雅黑");
  }
});

test("整个合同导出：总表 + 每个货号的三张表", async () => {
  const sups = (k) => [...new Set(t.services.purchaseOrders.lines(contract.id).filter((l) => l.kind === k && l.orderMat).map((l) => l.supplier))].sort((x, y) => x.localeCompare(y, "zh-CN"));
  const r = await t.api("GET", `/api/contracts/${contract.id}/export`, undefined, op);
  assert.equal(r.status, 200);
  const wb = await readBook(r.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), [
    "物料明细总表", "成本表",
    "FA10130-面料表", "FA10130-订单表", "FA10130-唛头表",
    "FA10131-面料表", "FA10131-订单表", "FA10131-唛头表", "FA10130-物料使用明细表", "FA10131-物料使用明细表",
    ...sups("sewing").map((s) => `${s}-车缝物料`),
    "图片", "条形码", "胶袋靠背板", "胶袋", "纸盒",
    "印绣花加工明细表", "订单排产明细及工费确认表", ...sups("fabric").map((s) => `${s}-面料分厂发货明细单`), "胶袋及纸盒使用明细表",
  ]);
  const use = wb.getWorksheet("FA10130-物料使用明细表");
  assert.deepEqual([1, 2, 7, 12, 14, 15].map((c) => use.getRow(1).getCell(c).value), ["类别", "货号", "标签", "色组", "物料图示", "净单耗"]);
  const rows = use.getSheetValues().slice(2).filter(Boolean);
  assert.ok(rows.every((v) => v[2] === "FA10130"), "一个货号一张");
  assert.ok(rows.length && rows.every((v) => v[7] === "车缝辅料"), "只列车缝辅料");
  assert.ok(rows.some((v) => v[12] === "不区分") && rows.some((v) => v[12] === "VAR.1"));
  const master = wb.getWorksheet("物料明细总表");
  assert.equal(master.getCell("C2").value, "FA10130");
  assert.equal(master.getCell("C102").value, "FA10131");
  assert.equal(master.getCell("BR52").value, 4014, "FA10130 全部订单总数");
  assert.ok(master.getColumn("H").hidden && master.getColumn("AQ").hidden, "标记列、没用到的尺码列藏起来");
  assert.ok(!master.getColumn("BH").hidden && !master.getColumn("BR").hidden, "用到的尺码和合计露出来");
  const order = wb.getWorksheet("FA10131-订单表");
  assert.equal(new Set(order.columns.slice(2).map((c) => c.width)).size, 1, "订单表颜色后面的尺码、合计都一样宽");
  sameAsGrid(wb.getWorksheet("FA10131-订单表"), buildStyleSheets(t.services.styles.context(ids.FA10131))[1], "FA10131 订单表");
});

test("包装物料：照参考表一种料一张，只出用到的，横版，只有胶袋尺码贴竖版；尺寸从名称里拆出来", async () => {
  const { sizeOf } = require("../server/sheets/packing-sheet");
  assert.equal(sizeOf({ label: "胶袋", name: "胶袋35*29" }), "35*29");
  assert.equal(sizeOf({ label: "纸盒防潮纸-1", name: "纸盒防潮纸-1107*26" }), "107*26");
  assert.equal(sizeOf({ label: "垫板", name: "胶袋靠背板", part: "32.5x24.5cm" }), "32.5x24.5cm");
  const r = await t.api("GET", `/api/contracts/${contract.id}/export?types=packing`, undefined, op);
  assert.equal(r.status, 200);
  const wb = await readBook(r.body);
  const ALL = ["图片", "外箱贴", "条形码", "胶袋靠背板", "胶袋", "纸盒", "纸盒靠背板", "纸盒印字拷贝纸", "素白防潮纸", "胶袋尺码贴"];
  const { buildPackingSheets } = require("../server/sheets");
  const board = buildPackingSheets([{ styleId: "s", style: {}, label: "胶袋背板", name: "胶袋背板30*24.5", orderMat: 115, unit: "张" }]);
  assert.deepEqual([board[0].name, board[0].get(3, 9)], ["胶袋靠背板", "30*24.5"], "品类写「胶袋背板」的跟「垫板」是一种");
  const names = wb.worksheets.map((w) => w.name);
  assert.ok(names.length && names.every((n, i) => ALL.includes(n) && (!i || ALL.indexOf(n) > ALL.indexOf(names[i - 1]))), names.join());
  for (const ws of wb.worksheets) assert.equal(ws.pageSetup.orientation, ws.name === "胶袋尺码贴" ? "portrait" : "landscape", ws.name);
});

test("成本表竖着排：一个货号一块，抬头一行，面料 / 车缝辅料先合计再一种一行，包装、工费一种一行，最后合计；预算、决算并排，数跟成本页一样", async () => {
  const r = await t.api("GET", `/api/contracts/${contract.id}/export?types=cost`, undefined, op);
  assert.equal(r.status, 200);
  const wb = await readBook(r.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["成本表"]);
  const ws = wb.getWorksheet("成本表");
  assert.deepEqual(ws.getRow(2).values.slice(1), ["项目", "部位 · 颜色", "单价", "单耗", "单位", "胶袋预算", "胶袋决算", "纸盒预算", "纸盒决算"]);
  assert.deepEqual([ws.pageSetup.orientation, ws.pageSetup.paperSize], ["portrait", 9], "A4 竖版");
  assert.ok(ws.columnCount <= 9, "不再一种辅料一列");
  const c = t.services.styles.context(ids.FA10130).computed.costing;
  assert.match(String(ws.getCell(3, 1).value), /^FA10130/);
  const rows = [];
  for (let k = 4; k <= ws.rowCount; k++) rows.push(ws.getRow(k).values.slice(1));
  const at = (label) => rows.find((v) => v[0] === label);
  assert.ok(Math.abs(at("面料成本（每件）")[5] - c.fabricBudgetPerPc) < 1e-9 && Math.abs(at("面料成本（每件）")[6] - c.fabricPerPc) < 1e-9, "面料成本");
  assert.ok(Math.abs(at("车缝辅料成本（每件）")[5] - c.sewingPerPc) < 1e-9, "车缝辅料成本");
  const total = at("合计");
  [c.bagBudget, c.bagCost, c.boxBudget, c.boxCost].forEach((v, j) => {
    assert.ok(Math.abs(total[5 + j] - v) < 1e-9, "胶袋 / 纸盒的预算、决算");
    const [f, k] = [j < 2 ? "bag" : "box", j % 2 ? "cost" : "budget"];
    assert.ok(Math.abs(c.items.reduce((t, it) => t + (it[f] ? it[k] : 0), 0) - v) < 1e-9, "每列从上加到下就是合计");
  });
  const pk = c.items.filter((it) => it.kind === "packing");
  assert.ok(pk.length && at("包装辅料成本（每件）"), "包装辅料先合计");
  assert.ok(Math.abs(at("包装辅料成本（每件）")[5] - pk.reduce((t, it) => t + (it.bag ? it.cost : 0), 0)) < 1e-9, "包装辅料胶袋合计");
  const fi = rows.indexOf(at("面料成本（每件）"));
  const fab = c.items.filter((it) => it.kind === "fabric");
  fab.forEach((it, k) => assert.ok(Math.abs(rows[fi + 1 + k][5] - it.budget) < 1e-9 && Math.abs(rows[fi + 1 + k][6] - it.cost) < 1e-9, "每个色组的面料一行"));
  const fabLines = t.services.styles.context(ids.FA10130).doc.materials.filter((m) => m.kind === "fabric").flatMap((m) => m.lines.map((l) => `VAR.${l.colorIdx} ${m.name}`));
  assert.deepEqual(rows.slice(fi + 1, fi + 1 + fab.length).map((v) => v[0]), fabLines, "每个色组一行，前面标 VAR.几");
});

test("款式图不进面料表（导出、网页预览都没有），成本表里还在、按原比例不出格", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "IMG-EXPORT" }, op)).body.contract;
  const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: "PIC-1" }, op)).body.style;
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
  const form = new FormData();
  form.append("file", new Blob([jpeg], { type: "image/jpeg" }), "a.jpg");
  form.append("width", "800");
  form.append("height", "600");
  assert.equal((await t.api("POST", `/api/styles/${s.id}/images`, form, op)).status, 200);
  const ws = (await readBook((await t.api("GET", `/api/styles/${s.id}/export`, undefined, op)).body)).getWorksheet("面料表");
  assert.equal(ws.getImages().length, 0);
  ws.eachRow((row) => row.eachCell((cell) => assert.notEqual(cell.value, "款式图")));
  assert.equal((await t.api("GET", `/api/styles/${s.id}/sheets`, undefined, op)).body.sheets[0].pictures.length, 0);
  const cost = (await readBook((await t.api("GET", `/api/contracts/${c.id}/export?types=cost`, undefined, op)).body)).worksheets[0];
  const [pic] = cost.getImages();
  const { width, height } = pic.range.ext;
  assert.ok(Math.abs(width / height - 800 / 600) < 0.02 && height <= cost.getRow(pic.range.tl.nativeRow + 1).height * 96 / 72);
});

test("物料图几张的：两张一排往下排，行跟着加高、那列放宽，每张按原比例、不出这一行也不叠在一起；一张的跟以前一样", async () => {
  const { writeGrids } = require("../server/exporters/xlsx-writer");
  const { buildUsageSheets, buildMasterSheet, buildPoSheet, buildBagBoxSheet, buildSewingSheets } = require("../server/sheets");
  const { buildTrimPoSheet } = require("../server/sheets/po-sheet");
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
  const imgs = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, width: i % 2 ? 300 : 800, height: 600 }));
  const sheets = (n) => {
    const ctx = t.services.styles.context(ids.FA10130);
    ctx.materialImages = Object.fromEntries(ctx.doc.materials.map((m) => [m.id, imgs(n)]));
    const line = { materialId: "m", kind: "sewing", supplier: "甲", label: "洗标", name: "洗标", color: "白", unit: "个", orderMat: 10, amount: 1, images: imgs(n), style: { factory: "乙厂" } };
    const po = { contract: { contractNo: "C" }, order: { poNo: "ML001", supplier: "甲" }, lines: [line] };
    return [buildUsageSheets([ctx])[0], buildMasterSheet([ctx]), buildTrimPoSheet(po), buildPoSheet({ ...po, lines: [{ ...line, kind: "fabric" }] }), buildBagBoxSheet([ctx], ""),
      ...buildSewingSheets([line, { ...line, label: "主标", bySize: [["S", "", 5]] }], () => imgs(n))];
  };
  const one = sheets(1), six = sheets(6), three = sheets(3);
  // 物料删了、图还没清（下次启动才清）：总表的图片列不放宽
  assert.ok(buildMasterSheet([{ ...t.services.styles.context(ids.FA10130), materialImages: { gone: imgs(1) } }]).toJSON().cols[37] < 5);
  // 一格几张的用小图，一张的用原图；内容一样的整个文件只存一份
  const media = async (g) => { const asked = []; const zip = await require("jszip").loadAsync(await writeGrids([g], (id, small) => { asked.push(small); return jpeg; })); return [new Set(asked), Object.keys(zip.files).filter((f) => /^xl\/media\/./.test(f)).length]; };
  assert.deepEqual(await media(six[0]), [new Set([true]), 1]);
  assert.deepEqual(await media(one[0]), [new Set([false]), 1]);
  for (const [k, g] of six.entries()) {
    const name = g.toJSON().name, ws = (await readBook(await writeGrids([g], () => jpeg))).worksheets[0], pic = g.toJSON().pictures[0];
    assert.equal(g.toJSON().rows[pic.r], 3 * one[k].toJSON().rows[pic.r], `${name}：6 张放三排`);
    assert.equal(three[k].toJSON().rows[pic.r], 2 * one[k].toJSON().rows[pic.r], `${name}：3 张放两排`);
    assert.ok(g.toJSON().cols[pic.c - 1] >= 20 && one[k].toJSON().pictures[0].per === undefined, name);
    const px = (c) => ws.getColumn(c).width * 7, high = ws.getRow(pic.r).height * 96 / 72;
    const box = ws.getImages().filter((p) => p.range.tl.nativeRow === pic.r - 1).map(({ range: { tl, ext } }) => ({ x: tl.nativeColOff / 9525, y: tl.nativeRowOff / 9525, w: ext.width, h: ext.height, col: tl.nativeCol }));
    assert.equal(box.length, 6, name);
    box.forEach((b, i) => {
      assert.ok(b.col === pic.c - 1 && b.x >= 0 && b.x + b.w <= px(pic.c) && b.y >= 0 && b.y + b.h <= high, `${name}：第 ${i + 1} 张在格子里`);
      assert.ok(Math.abs(b.w / b.h - (i % 2 ? 0.5 : 800 / 600)) < 0.06, `${name}：第 ${i + 1} 张没压扁`);
      box.slice(0, i).forEach((o) => assert.ok(b.x >= o.x + o.w || o.x >= b.x + b.w || b.y >= o.y + o.h || o.y >= b.y + b.h, `${name}：没叠在一起`));
    });
  }
});

test("同一张图连着放两行，放进文件的还是那张（exceljs 会串成别的图）", async () => {
  const { addGridSheet } = require("../server/exporters/xlsx-writer");
  const { createGrid } = require("../server/sheets/grid");
  const jpeg = (id) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(id.padEnd(50, id))]);
  const orders = ["ABBC", "CAABBA", "BBAAC"], wb = new (require("exceljs").Workbook)();
  orders.forEach((s, k) => {
    const g = createGrid(`S${k}`, { cols: [20] });
    [...s].forEach((id, i) => g.height(i + 1, 50).pictures(i + 1, [{ id, width: 10, height: 10 }], { col: 1 }));
    addGridSheet(wb, g, new Set(), jpeg);
  });
  const book = await readBook(Buffer.from(await wb.xlsx.writeBuffer()));
  const got = book.worksheets.map((ws) => ws.getImages().sort((a, b) => a.range.tl.nativeRow - b.range.tl.nativeRow).map((p) => String.fromCharCode(book.getImage(p.imageId).buffer[4])).join(""));
  assert.deepEqual(got, orders);
});

test("唛头表：每列列宽、每行行高都写进文件（没写的 WPS 会走样）；标志的起点落在所在那行里，色组多也不跑位", async () => {
  const { writeGrids } = require("../server/exporters/xlsx-writer");
  const { logoData } = require("../server/sheets/logos");
  const ctx = t.services.styles.context(ids.FA10130);
  const colors = [1, 2, 3, 4, 5, 6].map((idx) => ({ ...ctx.doc.colors[0], idx }));
  const mark = buildStyleSheets({ ...ctx, doc: { ...ctx.doc, colors } })[2];
  const buffer = await writeGrids([mark], logoData);
  const xml = await (await require("jszip").loadAsync(buffer)).file("xl/worksheets/sheet1.xml").async("string");
  assert.equal([...xml.matchAll(/<col min="(\d+)" max="(\d+)"/g)].reduce((n, m) => n + (m[2] - m[1] + 1), 0), mark.toJSON().cols.length);
  const ws = (await readBook(buffer)).worksheets[0];
  const widths = ctx.doc.sizes.map((_, i) => ws.getColumn(5 + i).width);
  assert.equal(new Set(widths).size, 1, `尺码列要一样宽：${widths}`);
  for (let r = 1; r <= ws.rowCount; r++) assert.ok(ws.getRow(r).height > 0, `第 ${r} 行没有行高`);
  assert.equal(ws.getImages().length, 2);
  for (const p of ws.getImages()) assert.ok(p.range.tl.nativeRowOff / 9525 < ws.getRow(p.range.tl.nativeRow + 1).height * 96 / 72);
});

test("胶袋及纸盒使用明细表：一个货号一行；防潮纸有采购写「使用详见附页」、没有打 X", async () => {
  const get = () => t.services.export.sheets("contract", { id: contract.id, types: "bagBox" }, null).sheets[0];
  const { doc, computed } = t.services.styles.context(ids.FA10131);
  const g = get();
  assert.equal(g.name, "胶袋及纸盒使用明细表");
  const row = (r) => Object.fromEntries(g.cells.filter((c) => c.r === r).map((c) => [g.cells.find((h) => h.r === 2 && h.c === c.c).v, c.v]));
  const v = [3, 4].map(row).find((x) => x["货号"] === "FA10131");
  assert.equal(v["胶袋总数"], computed.basis.bag.order);
  assert.equal(v["纸盒总数"], computed.basis.box.order);
  const bag = doc.materials.find((m) => m.label === "胶袋"), box = doc.materials.find((m) => m.label === "纸盒");
  const board = doc.materials.find((m) => m.label === "垫板");
  assert.deepEqual([v["胶袋供应商"], v["胶袋式样"], v["胶袋尺寸"], v["胶袋背板尺寸"], v["盒盖颜色"], v["盒盖尺寸"], v["塑料夹子"]],
    [bag.supplier, bag.lines[0].color, bag.part, board.part, box.lines[0].color, box.part, "2"], "胶袋式样 = 胶袋的颜色");
  const { buildBagBoxSheet } = require("../server/sheets");
  const sized = t.services.styles.context(ids.FA10131);
  Object.assign(sized.doc.materials.find((m) => m.label === "胶袋"), { bySize: true, sizeSpecs: { S: "30*40", M: "31*40" }, sizeSpecUnit: "cm" });
  Object.assign(sized.doc.materials.find((m) => m.label === "垫板"), { label: "胶袋背板", name: "胶袋背板30*24.5" });
  assert.equal(buildBagBoxSheet([sized], "").get(3, 11), "S 30*40cm、M 31*40cm", "按尺码订的写每码规格");
  assert.equal(buildBagBoxSheet([sized], "").get(3, 12), "30*24.5", "尺寸写在名称里");
  const moist = (orderMat) => {
    const ctx = t.services.styles.context(ids.FA10131);
    ctx.doc.materials.forEach((m, i) => { if (m.label === "素白防潮纸") ctx.computed.materials[i].lines.forEach((l) => { l.orderMat = orderMat; }); });
    return buildBagBoxSheet([ctx], "").get(3, 19);
  };
  assert.deepEqual([moist(5), moist(0)], ["使用详见附页", "X"]);
});

test("不区分尺寸的车缝辅料：物料名称后面有物料颜色，一个颜色一行；同色的几个色组合一行", () => {
  const { buildSewingSheets } = require("../server/sheets");
  const line = (color, orderMat) => ({ materialId: "m1", kind: "sewing", supplier: "甲", label: "纽扣", name: "四眼扣", color, unit: "个", orderMat, style: { artNo: "FA1", factory: "乙厂" } });
  const g = buildSewingSheets([line("黑", 10), line("白", 5), line("黑", 7)])[0].toJSON();
  const row = (r) => g.cells.filter((x) => x.r === r).map((x) => x.v);
  const h = row(2);
  assert.equal(h[h.indexOf("物料名称") + 1], "物料颜色");
  const at = (r, name) => g.cells.find((x) => x.r === r && x.c === h.indexOf(name) + 1).v;
  assert.deepEqual([3, 4].map((r) => [at(r, "物料颜色"), at(r, "订货数")]).sort(), [["白", 5], ["黑", 17]].sort());
});

const payRows = (g) => { // [供应商, 服装工厂, 合同号, 数量, 单价, 金额]；小计、合计行只有第一格和金额
  const last = Math.max(...g.toJSON().cells.map((x) => x.r));
  return Array.from({ length: last - 2 }, (_, i) => [1, 2, 4, 8, 10, 11].map((c) => g.get(i + 3, c)));
};
const payTotal = (label, v) => [label, null, null, null, null, v];

test("应付供应商：每条入库一行（合同号、数量、单价、金额），按供应商、服装工厂排；台账一行几个工厂的拆开，加起来跟采购金额一分不差", () => {
  const { buildPayableSheet } = require("../server/sheets");
  const g = buildPayableSheet([{ no: "ML1", supplier: "甲", qty: 3, price: 33.33, unit: "公斤", parts: { A厂: 1, B厂: 2 } }, { no: "ML2", supplier: "甲", qty: 1, price: 10, unit: "公斤", parts: { B厂: 1 } }, { no: "ML3", supplier: "乙", qty: 2, price: null, unit: "公斤", parts: { "": 2 } }],
  [["ML1", "甲", "A厂", 1], ["ML1", "甲", "B厂", 2], ["ML2", "甲", "B厂", 1], ["ML3", "乙", "", 2]].map(([no, supplier, factory, qty]) => ({ no, supplier, factory, qty, unit: "公斤" })));
  assert.deepEqual(payRows(g), [
    ["甲", "A厂", "ML1", 1, 33.33, 33.33],
    ["甲", "B厂", "ML1", 2, 33.33, 66.66],
    ["甲", "B厂", "ML2", 1, 10, 10],
    payTotal("甲　B厂　小计", 76.66),
    payTotal("甲　合计", 109.99),
    ["乙", "（没填工厂）", "ML3", 2, null, null],
    payTotal("乙　合计", 0),
    payTotal("总计", 109.99),
  ]);
});

test("采购入库、出库台账：同名同色连着的加小计（冲、退库是红字负数，减掉），不连着的不加；最下面只有一行合计 = 各条金额相加（小计不重复算）", () => {
  const { buildLedgerSheet } = require("../server/sheets");
  const row = (name, color, qty, price = 10) => ({ date: "2026-12-23", name, color, qty, price, unit: "公斤" });
  const rows = [row("汗布", "红", 5), row("汗布", "蓝", 100), row("汗布", "蓝", -20, 10.000000000000002), row("汗布", "红", 7, 12)];
  const g = buildLedgerSheet({ kind: "out", rows }).toJSON();
  const at = (r) => [1, 5, 6, 7, 9, 10].map((c) => (g.cells.find((x) => x.r === r && x.c === c) || {}).v ?? null);
  assert.deepEqual([6, 8].map(at), [["小计", "汗布", "蓝", 80, 10, 800], ["合计", null, null, null, null, 934]]);
  assert.equal(Math.max(...g.cells.map((x) => x.r)), 8);
  assert.equal(g.cells.find((x) => x.r === 6 && x.c === 7).s, "l_dec_sub");
  const cents = buildLedgerSheet({ kind: "out", rows: [row("线", "", 0.3, 0.35), row("线", "", -0.3, 0.35)] }).toJSON();
  assert.equal(cents.cells.find((x) => x.r === 6 && x.c === 10).v, 0, "全退了合计是 0，不差一分");
  assert.deepEqual(buildLedgerSheet({ kind: "in", rows }).toJSON().cells.filter((x) => /计$/.test(x.v)).map((x) => x.v), ["小计", "合计"], "入库的一样");
  assert.deepEqual(g.cells.filter((x) => x.r === 5).map((x) => x.s).filter((k) => !k.endsWith("_red")), [], "负数那行红字");
});

test("应付供应商：冲（退回供应商）排在最后，红字负数，跟冲掉的那部分入库抵平，一分不差", () => {
  const { buildPayableSheet } = require("../server/sheets");
  const g = buildPayableSheet([{ supplier: "甲", qty: 0.3, price: 0.35, parts: { A厂: 0.3 } }, { supplier: "甲", qty: -0.3, price: 0.35, parts: { 冲: -0.3 } }, { supplier: "甲", qty: 2, price: 10, parts: { 重庆厂: 2 } }],
    [{ supplier: "甲", factory: "重庆厂", qty: 2 }]);
  assert.deepEqual(payRows(g).map((y) => [y[1] || y[0], y[3], y[5]]), [["重庆厂", 2, 20], ["冲", 0.3, 0.11], ["冲", -0.3, -0.11], ["甲　冲　小计", null, 0], ["甲　合计", null, 20]]);
  assert.equal(g.toJSON().cells.find((x) => x.r === 5 && x.c === 11).s, "l_dec_red");
  const ws = require("../server/exporters/xlsx-writer").addGridSheet(new ExcelJS.Workbook(), g);
  assert.equal(ws.getCell(5, 11).font.color.argb, "FFC9271D", "下载的也是红字");
});

test("应付供应商：照实际发到的工厂分：退库再发给别的工厂的算那个工厂，没发出去的算仓库，合计不变", () => {
  const { buildPayableSheet } = require("../server/sheets");
  const x = { no: "ML1", supplier: "甲", name: "汗布", color: "桃粉", unit: "公斤", price: 49 }, out = (factory, qty, more) => ({ ...x, factory, qty, ...more });
  const look = (ins, outs) => payRows(buildPayableSheet(ins, outs)).filter((y) => y[1]).map((y) => [y[1], y[3], y[5]]);
  // 入库 28 全给 A厂，退回 20 改发 B厂，再退回 7，冲 5 给供应商，仓库剩 2
  const ins = [{ ...x, qty: 28, parts: { A厂: 28 } }, { ...x, qty: -5, parts: { 冲: -5 } }], outs = [out("A厂", 28), out("B厂", 20), out("A厂", -20), out("A厂", -7)];
  assert.deepEqual(look(ins, outs), [["A厂", 1, 49], ["B厂", 20, 980], ["仓库", 2, 98], ["冲", 5, 245], ["冲", -5, -245]]);
  const all = payRows(buildPayableSheet(ins, outs));
  assert.deepEqual(all.at(-1), payTotal("甲　合计", 1127));
  // 两批入库：先照各批自己定的工厂，改发的从剩下的里拿；别的颜色不串
  assert.deepEqual(look([{ ...x, qty: 10, price: 1, parts: { A厂: 10 } }, { ...x, qty: 10, price: 2, parts: { B厂: 10 } }], [out("B厂", 14), out("A厂", 6), out("C厂", 9, { color: "黑" })]),
    [["A厂", 6, 6], ["B厂", 4, 4], ["B厂", 10, 20]]);
});

test("供应商只差大小写、带单引号，也能导出，一家一张", async () => {
  const { writeGrids } = require("../server/exporters/xlsx-writer");
  const { buildFabricShipSheets } = require("../server/sheets");
  const fab = (supplier) => ({ kind: "fabric", factory: "A厂", supplier, name: "汗布", color: "红", orderMat: 1, style: {} });
  const wb = await readBook(await writeGrids(buildFabricShipSheets(["YKK", "ykk", "'abc", "Levi's"].map(fab), ""), () => null));
  assert.equal(wb.worksheets.length, 4);
  assert.ok(wb.worksheets.every((w) => !w.name.includes("'")));
});

test("下载的每一行都写了行高；折行放不下的撑高，不然 WPS 打开跟预览不一样", async () => {
  const { writeGrids } = require("../server/exporters/xlsx-writer");
  const { createGrid } = require("../server/sheets/grid");
  const g = createGrid("行高", { cols: [10], defaultRowHeight: 18 }).set(1, 1, "短", "k_cell").set(3, 1, "很长很长很长很长很长很长的字", "k_cell");
  const ws = (await readBook(await writeGrids([g], () => null))).worksheets[0];
  assert.deepEqual([ws.getRow(1).height, ws.getRow(2).height], [18, 18]);
  assert.ok(ws.getRow(3).height > 36);
});

test("采购合同明细按 物料品类 → 名称 → 颜色 → 尺寸 → 发往工厂 排，不先按货号", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "PO-SORT" }, op)).body.contract;
  const user = t.repos.users.byPhone(OPERATOR.phone);
  const { packings } = (await t.api("GET", "/api/packings", undefined, op)).body;
  // 货号 A 发乙厂、货号 B 发甲厂：同一种料同色时甲厂（B）排前面
  for (const [artNo, factory] of [["A1", "乙厂"], ["B1", "甲厂"]]) {
    const doc = FIXTURES[0].build();
    doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id, used: true }));
    t.services.styles.createFromDoc(c.id, { ...doc, artNo, factory }, user);
  }
  const all = t.services.purchaseOrders.lines(c.id).filter((l) => l.kind === "sewing");
  const made = await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: all[0].supplier, poNo: "SORT1", keys: all.filter((l) => l.supplier === all[0].supplier).map((l) => l.key) }, op);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const po = made.body.order;
  const rows = t.services.purchaseOrders.exportContext(po.id).lines;
  const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
  const { SIZES } = require("../shared/sizes");
  const cmp = (a, b) => zh(a.label, b.label) || zh(a.baseName || a.name, b.baseName || b.name) || zh(a.color, b.color)
    || (SIZES.indexOf(a.size) + 1 || 99) - (SIZES.indexOf(b.size) + 1 || 99) || zh(a.factory, b.factory);
  for (let i = 1; i < rows.length; i++) assert.ok(cmp(rows[i - 1], rows[i]) <= 0, `第 ${i} 行顺序不对`);
  assert.deepEqual([rows[0].artNo, rows[1].artNo], ["B1", "A1"], "同一种料两个工厂挨着，按工厂排");
});

test("采购合同纸面：同料同色用在两个部位合一行，金额照合起来的数量 × 单价；单价 0.025 照写", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "PRICE" }, op)).body.contract;
  const { packings } = (await t.api("GET", "/api/packings", undefined, op)).body, doc = FIXTURES[0].build();
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
  const tag = doc.materials.find((m) => m.kind === "sewing");
  Object.assign(tag, { bySize: true, sizeSpecs: {}, basis: "all", netUse: 1, lossRate: 0, confirmUse: null, roundQty: true });
  tag.lines = [{ ...tag.lines[0], color: "同色", price: 0.025 }];
  doc.materials.push({ ...structuredClone(tag), part: "另一个部位" });
  t.services.styles.createFromDoc(c.id, doc, { id: t.db.prepare("SELECT id FROM users LIMIT 1").get().id, name: "" });
  const lines = t.services.purchaseOrders.lines(c.id).filter((l) => l.name === tag.name && l.color === "同色");
  const po = (await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: tag.supplier, poNo: "P1", keys: lines.map((l) => l.key) }, op)).body.order;
  const rows = t.services.purchaseOrders.exportContext(po.id).lines, r2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;
  assert.ok(lines.length === 2 && rows.length === lines[0].bySize.length, "两个部位合成一行，一码一行");
  for (const r of rows) assert.equal(r.amount, r2(r.orderMat * 0.025), `${r.name} ${r.orderMat}`);
  assert.ok(rows.some((r) => r2(lines.reduce((n, l) => n + r2(l.bySize.find((x) => x[0] === r.size)[2] * 0.025), 0)) !== r.amount), "样本里有各算各的会差一分的");
  const [g] = (await t.api("GET", `/api/sheets/purchaseOrder?id=${po.id}`, undefined, op)).body.sheets;
  const price = g.cells.find((x) => x.v === 0.025);
  assert.equal(price.s, "p_price");
});

test("按分数订的料（外箱贴按箱、条形码按码）：采购合同只写合计，后面附「订货明细」照 AB / PB / AS / PS 拆", async () => {
  const id = ids.FA10130;
  const cur = (await t.api("GET", `/api/styles/${id}`, undefined, op)).body;
  const doc = cur.style;
  const box = doc.materials.find((m) => m.label === "图片吊牌");
  const bar = doc.materials.find((m) => m.label === "条形码");
  Object.assign(box, { name: "外箱贴", label: "箱贴", basis: "pack", netUse: 2, lossRate: 0, bySize: false });
  Object.assign(bar, { basis: "pack", netUse: 1, lossRate: 0, bySize: true });
  const saved = await t.api("PUT", `/api/styles/${id}`, { doc, version: doc.version }, op);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const { computed: q } = (await t.api("GET", `/api/styles/${id}`, undefined, op)).body;
  const keys = [box, bar].map((m) => `${m.id}:`);
  const po = (await t.api("POST", `/api/contracts/${contract.id}/purchase-orders`, { supplier: "黄骅浩通", poNo: "BFL009", keys }, op)).body.order;
  const { sheets } = (await t.api("GET", `/api/sheets/purchaseOrder?id=${po.id}`, undefined, op)).body;
  assert.deepEqual(sheets.map((s) => s.name), ["采购订单-BFL009", "外箱贴订货明细", "胶袋条形码+尺码贴订货明细"]);
  const at = (s, r, c) => (s.cells.find((x) => x.r === r && x.c === c) || {}).v;
  const rowOf = (name) => sheets[0].cells.find((x) => x.c === 2 && x.v === name).r; // 辅料采购订单：名称第 2 列，订料数第 11 列
  const boxes = q.packings.reduce((n, p) => n + p.boxes, 0);
  assert.equal(at(sheets[0], rowOf("外箱贴"), 11), boxes * 2, "外箱贴 = 箱数 × 2");
  assert.equal(sheets[0].cells.filter((x) => x.c === 2 && x.v === "胶袋条形码+尺码贴").length, 1, "条形码不按码拆行");
  assert.equal(at(sheets[0], rowOf("胶袋条形码+尺码贴"), 11), q.cut.total);
  // 外箱贴明细：一个货号一行，四个后缀 + 合计；合计跟采购合同一样
  const [, bx, br] = sheets;
  assert.deepEqual([8, 9, 10, 11, 12].map((c) => at(bx, 1, c)), ["胶袋正配箱贴/AB", "胶袋非正配箱贴/PB", "纸盒正配箱贴/AS", "纸盒非正配箱贴/PS", "合计"]);
  const ab = q.packings.filter((p) => p.code === "AB").reduce((n, p) => n + p.boxes, 0);
  assert.deepEqual([at(bx, 2, 3), at(bx, 2, 8), at(bx, 2, 12)], ["FA10130", ab * 2, boxes * 2]);
  // 条形码明细：色组 × 后缀一行，每码一列，合计 = 件数
  assert.deepEqual([8, 9, 10].map((c) => at(br, 1, c)), ["色组", "颜色", "后缀"]);
  const last = Math.max(...br.cells.map((x) => x.r)), lastCol = Math.max(...br.cells.map((x) => x.c));
  assert.equal(at(br, last, 1), "合计");
  assert.equal(at(br, last, lastCol), q.cut.total);
  // 先按后缀 AB、PB、AS、PS，同一个后缀里再按色组；采购合同附的明细、包装物料的「条形码」一个顺序
  const order = (g, from, to) => g.cells.filter((x) => x.c === 10 && x.r >= from && x.r < to && x.v).map((x) => `${x.v} ${String(at(g, x.r, 8)).replace("：", "")}`);
  const got = order(br, 2, last), rank = (x) => ["AB", "PB", "AS", "PS"].indexOf(x.slice(0, 2)) * 100 + Number(x.split("VAR.")[1]);
  assert.ok(new Set(got.map((x) => x.slice(0, 2))).size > 1 && new Set(got.map((x) => x.slice(3))).size > 1, got.join());
  assert.deepEqual(got, [...got].sort((x, y) => rank(x) - rank(y)));
  const pk = t.services.export.sheets("contract", { id: contract.id, types: "packing", styles: id }, null).sheets.find((g) => g.name === "条形码");
  assert.deepEqual(order(pk, 3, 999), got);
});

test("按分数的外箱贴：成本按每件折（每箱用量 × 出运箱数 ÷ 出运件数），明细有损耗也加起来等于订料数", async () => {
  const { computeStyle } = require("../shared/calc");
  const doc = FIXTURES[0].build();
  const m = doc.materials.find((x) => x.label === "图片吊牌");
  Object.assign(m, { basis: "pack", netUse: 2, lossRate: 0.03, bySize: false, inBagCost: true, inBoxCost: true });
  const q = computeStyle(doc);
  const line = q.materials[doc.materials.indexOf(m)].lines[0];
  const shipBoxes = q.basis.pack.ship;
  assert.ok(shipBoxes > 0 && shipBoxes < q.basis.all.ship);
  assert.ok(Math.abs(line.costUse - (line.confirmUse * shipBoxes) / q.basis.all.ship) < 1e-9);
  assert.ok(line.costUse < 1, "每件成本不是每箱的 2 张");
});

test("导出预览按张取：给 sheet 只回那一张和各张名字；太长的表只回前面几百行", async () => {
  const all = (await t.api("GET", `/api/sheets/contract?id=${contract.id}`, undefined, op)).body.sheets;
  const one = (await t.api("GET", `/api/sheets/contract?id=${contract.id}&sheet=2`, undefined, op)).body;
  assert.deepEqual(one.names, all.map((g) => g.name));
  assert.equal(one.at, 2);
  assert.deepEqual(one.sheet, all[2]);
  assert.equal(one.cut, 0);

  const { firstRows } = require("../server/services/export.service");
  const { createGrid } = require("../server/sheets/grid");
  const big = createGrid("长表", { cols: [10] });
  for (let r = 1; r <= 1000; r++) big.set(r, 1, r);
  big.merge(299, 1, 302, 1);
  const cut = firstRows(big.toJSON(), 300);
  assert.deepEqual([cut.rows, cut.cut], [1000, 300]);
  assert.ok(cut.sheet.cells.every((c) => c.r <= 300));
  assert.deepEqual(cut.sheet.merges, [[299, 1, 300, 1]]);
});

test("印绣厂的采购合同出成印绣加工合同（负责人、固定条款）；面料分厂发货明细按发往工厂分块", () => {
  const { buildPoSheets, buildFabricShipSheets } = require("../server/sheets");
  const line = { kind: "print", label: "*加工服务*印花加工费", part: "上衣前片", name: "水印2套色", artNo: "FA1", factory: "惠民惠锦", unit: "件",
    price: 1.6, orderMat: 100, amount: 160, style: { modelNo: "M", modelName: "LL", fabricDesc: "汗布" } };
  const [g] = buildPoSheets({ contract: { contractNo: "SS2027订单" }, order: { poNo: "YX014", supplier: "滨州友艺", owner: "李婧", orderDate: "2026-10-10" }, lines: [line], contact: "王伟国" });
  const txt = g.toJSON().cells.map((c) => c.v);
  for (const t of ["SS2027 印绣加工合同", "印绣厂：滨州友艺", "负责人：王伟国", "YX014", "落单日期：2026.10.10"]) assert.ok(txt.includes(t), t);
  assert.ok(txt.some((v) => String(v).startsWith("要求2：")), "条款固定");
  assert.ok(txt.includes(160) && txt.includes(100), "金额、合计");
  const fab = (factory, color, q) => ({ kind: "fabric", factory, supplier: "苏州", name: "汗布", color, orderMat: q, salesperson: "李婧", style: {} });
  const ship = buildFabricShipSheets([fab("B厂", "红", 1), fab("A厂", "蓝", 2), { ...fab("A厂", "蓝", 9), supplier: "常州" }, fab("A厂", "蓝", 3)], "").map((x) => x.toJSON());
  assert.deepEqual(ship.map((x) => x.name), ["常州-面料分厂发货明细单", "苏州-面料分厂发货明细单"], "一个供应商一张");
  const s = ship[1];
  const rows = [3, 4, 5].map((r) => s.cells.filter((c) => c.r === r).map((c) => c.v));
  assert.deepEqual(rows[0], ["李婧", "苏州", "A厂", "汗布", "蓝", 5], "同厂同料同色加起来，厂 A-Z");
  assert.ok(rows[1].every((v) => v === null), "换厂空一行");
  assert.equal(rows[2][2], "B厂");
});

test("预算：面料按确认单耗 × 单价、各色组订单数平均（含附加费用），别的跟决算一样；订料 / 领料金额合计只算面料；面料单耗写确认单耗", () => {
  const { doc, computed } = t.services.styles.context(ids.FA10131);
  const c = computed.costing, fab = doc.materials.map((m, i) => [m, computed.materials[i]]).filter(([m]) => m.kind === "fabric");
  const sum = (k) => fab.reduce((s, [, x]) => s + x.lines.reduce((a, l) => a + l[k], 0), 0);
  assert.ok(Math.abs(c.orderAmountTotal - sum("orderAmount") - sum("extraFee")) < 1e-6 && Math.abs(c.pickAmountTotal - sum("pickAmount")) < 1e-6);
  assert.ok(Math.abs(c.bagBudget - (c.bagCost - c.fabricPerPc + fab.reduce((s, [m, x]) => s + x.lines.reduce((a, l, j) => a + l.confirmUse * m.lines[j].price * l.order + l.extraFee, 0), 0) / computed.basis.all.order)) < 1e-6);
  assert.ok(Math.abs(c.boxBudget - c.bagBudget - (c.boxCost - c.bagCost)) < 1e-6);
  const it = c.items.find((x) => x.kind === "fabric");
  assert.equal(it.use, computed.materials[it.i].lines[0].confirmUse);
  // 用户手写的 FC3393：(0.25×50 + 0.26×58) × 819 + (0.25×51 + 0.26×58) × 1076，加附加费用 434，÷ 1895
  const { computeCosting } = require("../shared/calc/costing");
  const line = (use, price, order, extraFee) => ({ unitCost: use * price, order, extraFee, orderAmount: 0, pickAmount: 0 });
  const mat = (...prices) => ({ kind: "fabric", lines: prices.map((price, i) => ({ colorIdx: i + 1, price })) });
  const got = computeCosting({ materials: [mat(50, 51), mat(58, 58)] }, { basis: { all: { order: 1895, ship: 1983 } } },
    [{ lines: [line(0.25, 50, 819, 0), line(0.25, 51, 1076, 0)] }, { lines: [line(0.26, 58, 819, 187), line(0.26, 58, 1076, 247)] }]);
  assert.equal(got.fabricBudgetPerPc.toFixed(4), ((52533.1 + 434) / 1895).toFixed(4));
  assert.deepEqual(got.items.map((x) => [x.vars, x.prices, x.budget.toFixed(2)]),
    [[[1], [50], "5.40"], [[2], [51], "7.24"], [[1], [58], "6.62"], [[2], [58], "8.69"]], "单价一样的两个色组也各列一行");
});

test("辅料采购订单的条款按这家厂在工厂管理里选的那套：1 含税不含运费，2 胶袋纸盒要求 + 订货人，3 追染色样 + 违约条款", () => {
  const { buildPoSheets } = require("../server/sheets");
  const ctx = (terms) => ({ contract: { contractNo: "SS2027订单" }, order: { poNo: "FL1", supplier: "某厂", owner: "李婧", orderDate: "2026-09-27", delivery: "2026-10-20" },
    lines: [{ kind: "sewing", label: "小花", name: "丝带", color: "黑", artNo: "FA1", factory: "天津峻亦", unit: "个", price: 0.2, orderMat: 10, amount: 2 }], contact: "黄李平", terms });
  const text = (n) => buildPoSheets(ctx(n))[0].toJSON().cells.map((c) => String(c.v));
  const t1 = text(undefined), t2 = text(2), t3 = text(3);
  assert.ok(t1.includes("★以上单价包含13%增值税、不含运费！") && t1.includes("负责人：黄李平") && t1.includes("请严守交期，确保质量！"));
  assert.ok(t2.some((v) => v.startsWith("★要求6：")) && t2.includes("订货人：李婧") && !t2.includes("请严守交期，确保质量！"));
  assert.ok(t3.some((v) => v.startsWith("***交期延误及错发工厂违约条款")) && t3.some((v) => v.startsWith("注意3：")) && t3.includes("★交期要求：2026年10月20日前发货。"));
});

test("导出整个订单按供应商选了：车缝物料、物料使用明细只出这家的料，别家的不出", () => {
  const lines = t.services.purchaseOrders.lines(contract.id).filter((l) => l.kind === "sewing");
  const sups = [...new Set(lines.map((l) => l.supplier).filter(Boolean))];
  assert.ok(sups.length > 1, "样例里车缝辅料要有两家以上供应商");
  const [sup] = sups, other = sups.filter((s) => s !== sup);
  const text = (q) => t.services.export.sheets("contract", { id: contract.id, types: "sewing,usage", ...q }, null).sheets
    .flatMap((g) => g.cells.map((c) => String(c.v ?? "")));
  const all = text({}), only = text({ supplier: sup });
  assert.ok(other.some((s) => all.includes(s)), "不选供应商时别家也在");
  assert.ok(only.includes(sup) && !other.some((s) => only.includes(s)), "选了供应商只剩这家");
});

test("物料图跟色组行一样多：一个色组放自己那一张（物料使用明细、车缝物料、采购合同、总表）；不一样多的每行都放全部", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "PICVAR" }, op)).body.contract;
  const user = t.repos.users.byPhone(OPERATOR.phone), packings = t.repos.packings.list();
  const doc = FIXTURES[0].build();
  doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
  for (const m of doc.materials) if (m.basis === "color") for (const l of m.lines) l.color = `颜色${l.colorIdx}`; // 同名同色的会合成一行，这里要分开
  const id = t.services.styles.createFromDoc(c.id, doc, user);
  const m = t.services.styles.loadDoc(id).materials.find((x) => x.kind === "sewing" && x.label === "主标" && x.lines.length > 1);
  const n = m.lines.length, jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const pics = m.lines.map(() => t.services.styles.addImage(id, jpg, { width: 100, height: 50 }, user, null, m.id).id);
  const po = (await t.api("POST", `/api/contracts/${c.id}/purchase-orders`, { supplier: m.supplier, poNo: "PV1", keys: m.lines.map((l) => `${m.id}:${l.colorIdx}`) }, op)).body.order;
  const shown = (g) => g.pictures.map((p) => p.images.map((x) => x.id)).filter((x) => pics.includes(x[0]));
  const all = () => [...["usage", "sewing", "master"].map((types) => t.services.export.sheets("contract", { id: c.id, types }, null).sheets.flatMap(shown)),
    t.services.export.sheets("purchaseOrder", { id: po.id }, null).sheets.flatMap(shown)];
  for (const got of all()) assert.deepEqual(got.map((x) => x.length === 1 && x[0]).sort(), [...pics].sort());
  const [use] = t.services.export.sheets("contract", { id: c.id, types: "usage" }, null).sheets;
  for (const p of use.pictures) {
    const v = use.cells.find((x) => x.r === p.r && x.c === 12).v;
    assert.equal(p.images[0].id, pics[m.lines.findIndex((l) => `VAR.${l.colorIdx}` === v)], v);
  }
  pics.push(t.services.styles.addImage(id, jpg, { width: 100, height: 50 }, user, null, m.id).id);
  const [u2, , m2, p2] = all();
  assert.deepEqual(u2, m.lines.map(() => pics), "多一张就每行都放全部");
  assert.ok(m2.length === 1 && p2.length === 1 && p2[0].length === n + 1, "总表、采购合同一条物料只放一次");
});

test("排产明细的确认加工费：工费按「全部订单」算的也认得出来，纸盒工费不算", () => {
  const { buildScheduleSheet } = require("../server/sheets");
  const ctx = t.services.styles.context(ids.FA10131), labor = (basis, price) => ({ kind: "labor", basis, lines: [{ price }] });
  const fee = (...ls) => buildScheduleSheet([{ ...ctx, doc: { ...ctx.doc, materials: ls } }], "").get(3, 10);
  assert.deepEqual([fee(labor("all", 11.5), labor("box", 11.7)), fee(labor("box", 11.7), labor("bag", 12)), fee(labor("box", 11.7))], [11.5, 12, null]);
});
