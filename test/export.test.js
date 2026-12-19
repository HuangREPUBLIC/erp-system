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
    assert.match(decodeURIComponent(r.headers.get("content-disposition")), new RegExp(`FW2728订单-${artNo}-业务资料\\.xlsx`));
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
  const r = await t.api("GET", `/api/contracts/${contract.id}/export`, undefined, op);
  assert.equal(r.status, 200);
  const wb = await readBook(r.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), [
    "物料明细总表", "成本表",
    "FA10130-面料表", "FA10130-订单表", "FA10130-唛头表",
    "FA10131-面料表", "FA10131-订单表", "FA10131-唛头表", "物料使用明细表",
  ]);
  const use = wb.getWorksheet("物料使用明细表");
  assert.deepEqual([1, 2, 7, 12, 14, 15].map((c) => use.getRow(1).getCell(c).value), ["类别", "货号", "标签", "色组", "物料图示", "净单耗"]);
  const rows = use.getSheetValues().slice(2).filter(Boolean);
  assert.ok(rows.length && rows.every((v) => v[7] === "车缝辅料"), "只列车缝辅料");
  assert.ok(rows.some((v) => v[12] === "不区分") && rows.some((v) => v[12] === "VAR.1"));
  const master = wb.getWorksheet("物料明细总表");
  assert.equal(master.getCell("C2").value, "FA10130");
  assert.equal(master.getCell("C102").value, "FA10131");
  assert.equal(master.getCell("BR52").value, 4014, "FA10130 全部订单总数");
  assert.ok(master.getColumn("H").hidden && master.getColumn("AQ").hidden, "标记列、没用到的尺码列藏起来");
  assert.ok(!master.getColumn("BH").hidden && !master.getColumn("BR").hidden, "用到的尺码和合计露出来");
  sameAsGrid(wb.getWorksheet("FA10131-订单表"), buildStyleSheets(t.services.styles.context(ids.FA10131))[1], "FA10131 订单表");
});

test("成本表竖着排：一个货号一块，抬头一行，面料 / 车缝辅料先合计再一种一行，包装、工费一种一行，最后决算，数跟成本页一样", async () => {
  const r = await t.api("GET", `/api/contracts/${contract.id}/export?types=cost`, undefined, op);
  assert.equal(r.status, 200);
  const wb = await readBook(r.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["成本表"]);
  const ws = wb.getWorksheet("成本表");
  assert.deepEqual(ws.getRow(2).values.slice(1), ["项目", "部位 · 颜色", "单价", "单耗", "单位", "胶袋", "纸盒"]);
  assert.deepEqual([ws.pageSetup.orientation, ws.pageSetup.paperSize], ["portrait", 9], "A4 竖版");
  assert.ok(ws.columnCount <= 8, "不再一种辅料一列");
  const c = t.services.styles.context(ids.FA10130).computed.costing;
  assert.match(String(ws.getCell(3, 1).value), /^FA10130/);
  const rows = [];
  for (let k = 4; k <= ws.rowCount; k++) rows.push(ws.getRow(k).values.slice(1));
  const at = (label) => rows.find((v) => v[0] === label);
  assert.ok(Math.abs(at("面料成本（每件）")[5] - c.fabricPerPc) < 1e-9, "面料成本");
  assert.ok(Math.abs(at("车缝辅料成本（每件）")[5] - c.sewingPerPc) < 1e-9, "车缝辅料成本");
  const total = at("决算");
  assert.ok(Math.abs(total[5] - c.bagCost) < 1e-9 && Math.abs(total[6] - c.boxCost) < 1e-9, "胶袋 / 纸盒决算");
  const pk = c.items.filter((it) => it.kind === "packing");
  assert.ok(pk.length && at("包装辅料成本（每件）"), "包装辅料先合计");
  assert.ok(Math.abs(at("包装辅料成本（每件）")[5] - pk.reduce((t, it) => t + (it.bag ? it.cost : 0), 0)) < 1e-9, "包装辅料胶袋合计");
  const fi = rows.indexOf(at("面料成本（每件）"));
  const fab = c.items.filter((it) => it.kind === "fabric");
  fab.forEach((it, k) => assert.ok(Math.abs(rows[fi + 1 + k][5] - it.cost) < 1e-9, "每种面料一行"));
});

test("款式图放面料表最下面，一行 3 张、按原比例缩放不出格；网页预览也有", async () => {
  const c = (await t.api("POST", "/api/contracts", { contractNo: "IMG-EXPORT" }, op)).body.contract;
  const s = (await t.api("POST", `/api/contracts/${c.id}/styles`, { artNo: "PIC-1" }, op)).body.style;
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
  for (const [w, h] of [[800, 600], [600, 800], [1600, 400], [500, 500]]) {
    const form = new FormData();
    form.append("file", new Blob([jpeg], { type: "image/jpeg" }), "a.jpg");
    form.append("width", String(w));
    form.append("height", String(h));
    assert.equal((await t.api("POST", `/api/styles/${s.id}/images`, form, op)).status, 200);
  }
  const wb = await readBook((await t.api("GET", `/api/styles/${s.id}/export`, undefined, op)).body);
  const ws = wb.getWorksheet("面料表");
  const pics = ws.getImages();
  assert.equal(pics.length, 4);
  const rows = pics.map((p) => p.range.tl.nativeRow);
  assert.ok(rows[0] === rows[1] && rows[1] === rows[2] && rows[3] === rows[0] + 1, `一行 3 张：${rows}`);
  let label = null;
  ws.eachRow((row, r) => row.eachCell((cell) => { if (cell.value === "款式图") label = r; }));
  assert.equal(rows[0], label, "紧跟在「款式图」那行下面（nativeRow 从 0 数）");
  const rowPx = ws.getRow(rows[0] + 1).height * 96 / 72;
  for (const p of pics) {
    assert.ok(p.range.ext.height <= rowPx && p.range.ext.width > 0, "不超出行高");
  }
  const ratio = pics[0].range.ext.width / pics[0].range.ext.height;
  assert.ok(Math.abs(ratio - 800 / 600) < 0.02, "按原比例");
  const preview = (await t.api("GET", `/api/styles/${s.id}/sheets`, undefined, op)).body;
  assert.equal(preview.sheets[0].pictures.flatMap((p) => p.images).length, 4);
});
