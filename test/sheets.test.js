"use strict";
// 三张表和总表的版式内容，跟 FW2728 原表逐格核对。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { computeStyle } = require("../shared/calc");
const { buildStyleSheets, buildMasterSheet } = require("../server/sheets");
const { cell, colNo, assertClose, compareSheet, isFormulaResidue, isEmpty } = require("./helpers/expected");
const { styles, EXCEL_ROWS } = require("./fixtures/fw2728-docs");

const CONTRACT = { contractNo: "FW2728订单", salesperson: "李婧" };
const asSheet = (grid) => ({ get: grid.get, cells: grid.toJSON().cells });

for (const { build, sheetPrefix } of styles) {
  const doc = build();
  const ctx = { contract: CONTRACT, doc, computed: computeStyle(doc) };
  const [fabric, order, mark] = buildStyleSheets(ctx);

  test(`${doc.artNo} 面料表逐格一致`, () => compareSheet(asSheet(fabric), `${sheetPrefix}面料表`, 10));
  test(`${doc.artNo} 订单表逐格一致`, () => compareSheet(asSheet(order), `${sheetPrefix}订单表`, 11));
  test(`${doc.artNo} 唛头表逐格一致`, () => compareSheet(asSheet(mark), `${sheetPrefix}唛头表`, 11));
}

test("总表：两个货号的右半边数量、左半边订单/物料/决算跟原表一致", () => {
  const items = styles.map(({ build }) => {
    const doc = build();
    return { contract: CONTRACT, doc, computed: computeStyle(doc) };
  });
  const g = buildMasterSheet(items);
  const MASTER = "物料明细总表";
  const same = (r, c, label) => {
    const want = cell(MASTER, r, c);
    const ours = g.get(r, c);
    if (want === undefined || (isEmpty(ours) && isFormulaResidue(want))) return;
    assertClose(ours, want, `${label} 第${r}行 ${c}`);
  };

  // 表头
  for (let c = 1; c <= 70; c++) {
    const want = cell(MASTER, 1, c);
    if (want !== undefined) assert.equal(String(g.get(1, c)), String(want), `表头第${c}列`);
  }

  styles.forEach(({ blockStart: s }, i) => {
    const tag = items[i].doc.artNo;
    // 右半边 AM..BR：配比、各分数、汇总、主标/尺码号（第 s..s+58 行）
    for (let r = s; r <= s + 58; r++) for (let c = colNo("AP"); c <= colNo("BR"); c++) same(r, c, `${tag} 右半边`);
    for (let r = s; r <= s + 50; r++) same(r, colNo("AO"), `${tag} 分数名称`);
    // 左半边表头 10 行
    for (let r = s; r < s + 10; r++) for (const col of ["C", "J", "O", "R", "S", "Z", "AA", "AI"]) same(r, colNo(col), `${tag} 表头`);
    // 物料行（主标、尺码标在原表是交错排的，我们按物料排，不比位置）
    EXCEL_ROWS.forEach((offsets, mi) => {
      if (mi === 3 || mi === 4) return;
      for (const off of offsets) {
        for (const col of ["J", "K", "N", "O", "P", "Q", "S", "V", "W", "X", "Y", "Z", "AA", "AB", "AC", "AD", "AE", "AF", "AH"]) {
          same(s + off, colNo(col), `${tag} 物料${mi + 1}`);
        }
      }
    });
    // 决算
    for (const r of [s + 98, s + 99]) for (const col of ["J", "Q", "Z", "AA", "AB", "AJ", "AK"]) same(r, colNo(col), `${tag} 决算`);
  });
});

test("隐藏列跟原表一样：总表藏 H/I 标记列和没用到的尺码列；订单表、唛头表藏没用到的尺码空列", () => {
  const items = styles.map(({ build }) => {
    const doc = build();
    return { contract: CONTRACT, doc, computed: computeStyle(doc) };
  });
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  // 原表 FW2728：H..I、AQ..BG、BM..BQ 是隐藏的，只露出 XS..XL 和合计
  assert.deepEqual(buildMasterSheet(items).toJSON().hidden, [8, 9, ...range(43, 59), ...range(65, 69)]);
  const [, order, mark] = buildStyleSheets(items[0]);
  assert.deepEqual(order.toJSON().hidden, [8, 9, 10]);
  assert.deepEqual(mark.toJSON().hidden, [10]);
});
