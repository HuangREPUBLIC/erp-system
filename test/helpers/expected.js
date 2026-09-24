"use strict";
// 读 FW2728 原表的计算结果（scripts/dev/make_fixtures.py 生成），并提供「差不多相等」的比较。
const assert = require("node:assert/strict");
const EXPECTED = require("../fixtures/fw2728-expected.json");

// 列字母 → 列号：A=1、Z=26、AA=27 …
function colNo(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** 取原表某格的计算结果；没有值返回 undefined */
function cell(sheet, row, col) {
  const c = typeof col === "string" ? colNo(col) : col;
  return EXPECTED[sheet][`R${row}C${c}`];
}

const TOLERANCE = 1e-6;

/** 数字按误差比较，文字按原样比较；where 用来在失败时说明是哪一格 */
function assertClose(actual, expected, where) {
  if (typeof expected === "number") {
    assert.equal(typeof actual, "number", `${where}：应为数字 ${expected}，实际 ${actual}`);
    const ok = Math.abs(actual - expected) <= TOLERANCE * Math.max(1, Math.abs(expected));
    assert.ok(ok, `${where}：应为 ${expected}，实际 ${actual}`);
  } else {
    assert.equal(actual, expected, where);
  }
}

// 原表里「公式引用了空格子」留下的 0、-0.05、公斤，我们不写，比较时当作空
const isFormulaResidue = (v) => v === 0 || v === -0.05 || v === "公斤";
const isEmpty = (v) => v === null || v === undefined || v === "";

/**
 * 双向比一张表：原表有值的我们要有且相等；我们写了的原表里也要有。
 * @param {{ get(r, c): any, cells: {r, c, v}[] }} sheet 我们生成的表（Grid 或读回来的 xlsx）
 */
function compareSheet(sheet, sheetName, maxCol) {
  const want = EXPECTED[sheetName];
  let checked = 0;
  for (const [key, v] of Object.entries(want)) {
    const [, r, c] = key.match(/R(\d+)C(\d+)/).map(Number);
    if (c > maxCol) continue;
    const ours = sheet.get(r, c);
    if (isEmpty(ours) && isFormulaResidue(v)) continue;
    assertClose(ours, v, `${sheetName} 第${r}行第${c}列`);
    checked++;
  }
  for (const { r, c, v } of sheet.cells) {
    // 我们写 0 而原表是空：原订单表的「希腊非正配」两块没连公式（模板漏洞），我们照实显示数量
    if (isEmpty(v) || v === 0) continue;
    assert.notEqual(want[`R${r}C${c}`], undefined, `${sheetName} 第${r}行第${c}列多写了「${v}」`);
  }
  assert.ok(checked > 40, `${sheetName} 只核对了 ${checked} 格，太少了`);
}

module.exports = { EXPECTED, cell, colNo, assertClose, compareSheet, isFormulaResidue, isEmpty };
