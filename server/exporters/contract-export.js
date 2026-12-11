"use strict";
// 整个订单导出：第一页物料明细总表，后面每个货号三张表（表名前加货号），最后每张采购订单一页。
// 单张采购订单、入库单、出库单也从这里导出。
const ExcelJS = require("exceljs");
const { buildStyleSheets, buildMasterSheet, buildPoSheet, buildSlipSheet, buildLedgerSheet } = require("../sheets");
const { addGridSheet } = require("./xlsx-writer");

/** items = [{ contract, doc, computed, poNos, images }]，orders = [{ contract, order, lines }] → xlsx Buffer */
async function exportContract(items, orders = [], loadImage) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  const used = new Set();
  addGridSheet(wb, buildMasterSheet(items), used);
  for (const ctx of items) {
    for (const grid of buildStyleSheets(ctx)) {
      addGridSheet(wb, { ...grid.toJSON(), name: `${ctx.doc.artNo}-${grid.name}` }, used, loadImage);
    }
  }
  for (const ctx of orders) addGridSheet(wb, buildPoSheet(ctx), used);
  return wb.xlsx.writeBuffer();
}

/** ctx = { contract, order, lines } → xlsx Buffer */
async function exportPurchaseOrder(ctx) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  addGridSheet(wb, buildPoSheet(ctx));
  return wb.xlsx.writeBuffer();
}

/** 入库单 / 出库单 → xlsx Buffer */
async function exportSlip(slip) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  addGridSheet(wb, buildSlipSheet(slip));
  return wb.xlsx.writeBuffer();
}

/** 采购入库 / 采购出库台账 */
async function exportLedger(ledger) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  addGridSheet(wb, buildLedgerSheet(ledger));
  return wb.xlsx.writeBuffer();
}

module.exports = { exportContract, exportPurchaseOrder, exportSlip, exportLedger };
