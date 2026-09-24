"use strict";
// 三张表和总表的版式内容，跟 FW2728 原表逐格核对。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { computeStyle } = require("../shared/calc");
const { buildStyleSheets, buildMasterSheet } = require("../server/sheets");
const { EXPECTED, cell, colNo, assertClose } = require("./helpers/expected");
const { styles, EXCEL_ROWS } = require("./fixtures/fw2728-docs");

const CONTRACT = { contractNo: "FW2728订单", salesperson: "李婧" };

// 原表里「公式引用了空格子」留下的 0、-0.05、公斤，我们不写，比较时当作空
const isFormulaResidue = (v) => v === 0 || v === -0.05 || v === "公斤";
const isEmpty = (v) => v === null || v === undefined || v === "";

/** 双向比：原表有值的我们要有且相等；我们写了的原表里也要有 */
function compareGrid(grid, sheetName, maxCol) {
  const want = EXPECTED[sheetName];
  let checked = 0;
  for (const [key, v] of Object.entries(want)) {
    const [, r, c] = key.match(/R(\d+)C(\d+)/).map(Number);
    if (c > maxCol) continue;
    const ours = grid.get(r, c);
    if (isEmpty(ours) && isFormulaResidue(v)) continue;
    assertClose(ours, v, `${sheetName} 第${r}行第${c}列`);
    checked++;
  }
  for (const { r, c, v } of grid.toJSON().cells) {
    // 我们写 0 而原表是空：原订单表的「希腊非正配」两块没连公式（模板漏洞），我们照实显示数量
    if (isEmpty(v) || v === 0) continue;
    assert.notEqual(want[`R${r}C${c}`], undefined, `${sheetName} 第${r}行第${c}列多写了「${v}」`);
  }
  assert.ok(checked > 40, `${sheetName} 只核对了 ${checked} 格，太少了`);
}

for (const { build, sheetPrefix } of styles) {
  const doc = build();
  const ctx = { contract: CONTRACT, doc, computed: computeStyle(doc) };
  const [fabric, order, mark] = buildStyleSheets(ctx);

  test(`${doc.artNo} 面料表逐格一致`, () => compareGrid(fabric, `${sheetPrefix}面料表`, 10));
  test(`${doc.artNo} 订单表逐格一致`, () => compareGrid(order, `${sheetPrefix}订单表`, 11));
  test(`${doc.artNo} 唛头表逐格一致`, () => compareGrid(mark, `${sheetPrefix}唛头表`, 11));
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
