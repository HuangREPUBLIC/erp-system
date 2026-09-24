"use strict";
// 导出 Excel：读回来跟原表逐格一致；只导已通过的货号。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { startApp, ADMIN, OPERATOR } = require("./helpers/app");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { compareSheet } = require("./helpers/expected");

let t, admin, op, contract;
const ids = {};

before(async () => {
  t = await startApp();
  admin = await t.login(ADMIN);
  op = await t.login(OPERATOR);
  contract = (await t.api("POST", "/api/contracts", { contractNo: "FW2728订单", salesperson: "李婧" }, op)).body.contract;
  const packings = (await t.api("GET", `/api/contracts/${contract.id}`, undefined, op)).body.packings;
  // 走导入那条路建货号：FA10131 带着老表里那笔负的附加费用，手动保存不让存
  const opUser = t.repos.users.byPhone(OPERATOR.phone);
  for (const f of FIXTURES) {
    const doc = f.build();
    doc.packings = doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id }));
    const s = t.services.styles.createFromDoc(contract.id, doc, opUser);
    const sub = (await t.api("POST", `/api/styles/${s.id}/submit`, { version: s.version }, op)).body.style;
    await t.api("POST", `/api/styles/${s.id}/approve`, { version: sub.version }, admin);
    ids[doc.artNo] = s.id;
  }
  ids.draft = (await t.api("POST", `/api/contracts/${contract.id}/styles`, { artNo: "DRAFT-1" }, op)).body.style.id;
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

test("单个货号导出三张表，读回来跟原表逐格一致", async () => {
  for (const { build, sheetPrefix } of FIXTURES) {
    const artNo = build().artNo;
    const r = await t.api("GET", `/api/styles/${ids[artNo]}/export`, undefined, op);
    assert.equal(r.status, 200);
    assert.match(decodeURIComponent(r.headers.get("content-disposition")), new RegExp(`FW2728订单-${artNo}-三张表\\.xlsx`));
    const wb = await readBook(r.body);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ["面料表", "订单表", "唛头表"]);
    compareSheet(asSheet(wb.getWorksheet("面料表")), `${sheetPrefix}面料表`, 10);
    compareSheet(asSheet(wb.getWorksheet("订单表")), `${sheetPrefix}订单表`, 11);
    compareSheet(asSheet(wb.getWorksheet("唛头表")), `${sheetPrefix}唛头表`, 11);
    // 版式：抬头合并、字体
    const a1 = wb.getWorksheet("面料表").getCell("A1");
    assert.ok(a1.isMerged);
    assert.equal(a1.font.name, "微软雅黑");
  }
});

test("没通过审核的货号不能导出", async () => {
  const r = await t.api("GET", `/api/styles/${ids.draft}/export`, undefined, op);
  assert.equal(r.status, 409);
});

test("整个合同导出：总表 + 已通过货号的三张表，跳过没通过的", async () => {
  const r = await t.api("GET", `/api/contracts/${contract.id}/export`, undefined, op);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-skipped"), "1");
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
  compareSheet(asSheet(wb.getWorksheet("FA10131-订单表")), "102-货号-订单表", 11);
});
