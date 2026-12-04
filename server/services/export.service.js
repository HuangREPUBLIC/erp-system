"use strict";
// 导出：单个货号的业务资料（面料表、订单表、唛头表，以前叫三张表）、整个订单（总表 + 各货号业务资料 + 采购订单）、单张采购订单、导入模板，随时可导。
const { conflict } = require("../errors");
const { exportStyle } = require("../exporters/style-export");
const { exportContract, exportPurchaseOrder } = require("../exporters/contract-export");
const { exportImportTemplate } = require("../exporters/import-template");
const { buildPoSheet, CELL_STYLES } = require("../sheets");

// 文件名里不能有的字符换成 -
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\r\n]/g, "-").trim();

function createExportService({ repos, styles: stylesService, contracts: contractsService, purchaseOrders }) {
  const { oplog } = repos;
  const loadImage = (id) => repos.images.data(id);

  return {
    async style(id, user) {
      const ctx = stylesService.context(id);
      const buffer = await exportStyle(ctx, loadImage);
      oplog.add({ contractId: ctx.doc.contractId, styleId: id, user, action: "导出", detail: "业务资料" });
      return { filename: safeName(`${ctx.contract.contractNo}-${ctx.doc.artNo}-业务资料.xlsx`), buffer };
    },

    async contract(id, user) {
      const contract = contractsService.mustGet(id);
      const all = repos.styles.summariesByContract(id);
      if (!all.length) throw conflict("这个订单还没有货号");
      const buffer = await exportContract(all.map((s) => stylesService.context(s.id)), purchaseOrders.exportContexts(id), loadImage);
      oplog.add({ contractId: id, user, action: "导出订单", detail: `${all.length} 个货号` });
      return { filename: safeName(`${contract.contractNo}-订单.xlsx`), buffer };
    },

    async purchaseOrder(id, user) {
      const ctx = purchaseOrders.exportContext(id);
      const buffer = await exportPurchaseOrder(ctx);
      oplog.add({ contractId: ctx.order.contractId, user, action: "导出采购订单", detail: ctx.order.poNo });
      return { filename: safeName(`${ctx.contract.contractNo}-采购订单-${ctx.order.poNo}.xlsx`), buffer };
    },

    /** 采购订单网页预览，跟导出的是同一份表格模型 */
    purchaseOrderSheet: (id) => ({ styles: CELL_STYLES, sheets: [buildPoSheet(purchaseOrders.exportContext(id)).toJSON()] }),

    async importTemplate() {
      return { filename: "ERP导入模板.xlsx", buffer: await exportImportTemplate() };
    },
  };
}

module.exports = { createExportService };
