"use strict";
// 导出：单个货号三张表、整个合同（总表 + 各货号三张表 + 采购合同）、单张采购合同、导入模板，随时可导。
const { conflict } = require("../errors");
const { exportStyle } = require("../exporters/style-export");
const { exportContract, exportPurchaseOrder } = require("../exporters/contract-export");
const { exportImportTemplate } = require("../exporters/import-template");
const { buildPoSheet, CELL_STYLES } = require("../sheets");

// 文件名里不能有的字符换成 -
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\r\n]/g, "-").trim();

function createExportService({ repos, styles: stylesService, contracts: contractsService, purchaseOrders }) {
  const { oplog } = repos;

  return {
    async style(id, user) {
      const ctx = stylesService.context(id);
      const buffer = await exportStyle(ctx);
      oplog.add({ contractId: ctx.doc.contractId, styleId: id, user, action: "导出", detail: "三张表" });
      return { filename: safeName(`${ctx.contract.contractNo}-${ctx.doc.artNo}-三张表.xlsx`), buffer };
    },

    async contract(id, user) {
      const contract = contractsService.mustGet(id);
      const all = repos.styles.summariesByContract(id);
      if (!all.length) throw conflict("这个合同还没有货号");
      const buffer = await exportContract(all.map((s) => stylesService.context(s.id)), purchaseOrders.exportContexts(id));
      oplog.add({ contractId: id, user, action: "导出合同", detail: `${all.length} 个货号` });
      return { filename: safeName(`${contract.contractNo}-合同.xlsx`), buffer };
    },

    async purchaseOrder(id, user) {
      const ctx = purchaseOrders.exportContext(id);
      const buffer = await exportPurchaseOrder(ctx);
      oplog.add({ contractId: ctx.order.contractId, user, action: "导出采购合同", detail: ctx.order.poNo });
      return { filename: safeName(`${ctx.contract.contractNo}-采购合同-${ctx.order.poNo}.xlsx`), buffer };
    },

    /** 采购合同网页预览，跟导出的是同一份表格模型 */
    purchaseOrderSheet: (id) => ({ styles: CELL_STYLES, sheets: [buildPoSheet(purchaseOrders.exportContext(id)).toJSON()] }),

    async importTemplate() {
      return { filename: "ERP导入模板.xlsx", buffer: await exportImportTemplate() };
    },
  };
}

module.exports = { createExportService };
