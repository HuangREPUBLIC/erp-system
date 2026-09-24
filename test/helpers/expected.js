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

module.exports = { EXPECTED, cell, colNo, assertClose };
