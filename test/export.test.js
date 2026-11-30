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
  const packings = (await t.api("GET", `/api/contracts/${contract.id}`, undefined, op)).body.packings;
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

test("单个货号导出三张表，跟表格模型逐格一致", async () => {
  for (const { build } of FIXTURES) {
    const artNo = build().artNo;
    const r = await t.api("GET", `/api/styles/${ids[artNo]}/export`, undefined, op);
    assert.equal(r.status, 200);
    assert.match(decodeURIComponent(r.headers.get("content-disposition")), new RegExp(`FW2728订单-${artNo}-三张表\\.xlsx`));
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
    "物料明细总表",
    "FA10130-面料表", "FA10130-订单表", "FA10130-唛头表",
    "FA10131-面料表", "FA10131-订单表", "FA10131-唛头表",
  ]);
  const master = wb.getWorksheet("物料明细总表");
  assert.equal(master.getCell("C2").value, "FA10130");
  assert.equal(master.getCell("C102").value, "FA10131");
  assert.equal(master.getCell("BR52").value, 4014, "FA10130 全部订单总数");
  assert.ok(master.getColumn("H").hidden && master.getColumn("AQ").hidden, "标记列、没用到的尺码列藏起来");
  assert.ok(!master.getColumn("BH").hidden && !master.getColumn("BR").hidden, "用到的尺码和合计露出来");
  sameAsGrid(wb.getWorksheet("FA10131-订单表"), buildStyleSheets(t.services.styles.context(ids.FA10131))[1], "FA10131 订单表");
});
