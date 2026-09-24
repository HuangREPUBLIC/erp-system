"use strict";
// 整个合同导出：第一页物料明细总表，后面每个货号三张表（表名前加货号），跟原来的 Excel 文件结构一样。
const ExcelJS = require("exceljs");
const { buildStyleSheets, buildMasterSheet } = require("../sheets");
const { addGridSheet } = require("./xlsx-writer");

/** items = [{ contract, doc, computed }] → xlsx Buffer */
async function exportContract(items) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  const used = new Set();
  addGridSheet(wb, buildMasterSheet(items), used);
  for (const ctx of items) {
    for (const grid of buildStyleSheets(ctx)) {
      addGridSheet(wb, { ...grid.toJSON(), name: `${ctx.doc.artNo}-${grid.name}` }, used);
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { exportContract };
