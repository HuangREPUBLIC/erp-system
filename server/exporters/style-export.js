"use strict";
// 单个货号导出：面料表、订单表、唛头表三张放在一个文件里。
const ExcelJS = require("exceljs");
const { buildStyleSheets } = require("../sheets");
const { addGridSheet } = require("./xlsx-writer");

/** ctx = { contract, doc, computed } → xlsx Buffer */
async function exportStyle(ctx) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  const used = new Set();
  for (const grid of buildStyleSheets(ctx)) addGridSheet(wb, grid, used);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { exportStyle };
