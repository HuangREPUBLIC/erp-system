"use strict";
// 导出：单个货号的业务资料（面料表、订单表、唛头表，以前叫三张表）、整个订单（总表 + 各货号业务资料 + 采购订单）、单张采购订单、
// 入库单、出库单、采购入库 / 采购出库台账、导入模板，随时可导。
const { conflict } = require("../errors");
const { exportStyle } = require("../exporters/style-export");
const { exportContract, exportPurchaseOrder, exportSlip, exportLedger } = require("../exporters/contract-export");
const { exportImportTemplate } = require("../exporters/import-template");
const { buildPoSheet, CELL_STYLES } = require("../sheets");

// 文件名里不能有的字符换成 -
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\r\n]/g, "-").trim();

function createExportService({ repos, styles: stylesService, contracts: contractsService, purchaseOrders, stock }) {
  const { oplog } = repos;
  const loadImage = (id) => repos.images.data(id);
  /** 文件名里的季节：没选季节就是「全部」 */
  const seasonName = (contractId) => {
    const c = contractId ? repos.contracts.byId(contractId) : null;
    return c ? c.contractNo : "全部";
  };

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

    /** 入库单：一张采购订单（制单人是导出的人） */
    async receipt(id, user) {
      const slip = purchaseOrders.receiptSlip(id);
      const buffer = await exportSlip({ ...slip, maker: user.name });
      return { filename: safeName(`入库单-${slip.groups[0].no}${slip.date ? `-${slip.date}` : ""}.xlsx`), buffer };
    },

    /**
     * 出库单：同一天发到同一个工厂的各批（采购出库页上的一张），按来源订单号（和业务员）分组；
     * contractId 给了只要这个季节的（跟页面上看到的一样）
     */
    async outbound({ date, factory, contractId }, user) {
      const rows = stock.outbound().filter((x) => x.date === (date || "") && x.factory === (factory || "")
        && (!contractId || x.contractId === contractId));
      if (!rows.length) throw conflict("这张出库单没有东西，刷新页面再试");
      const groups = new Map();
      for (const x of rows) {
        const k = JSON.stringify([x.srcNo, x.salesperson]);
        if (!groups.has(k)) groups.set(k, { no: x.srcNo, salesperson: x.salesperson, rows: [] });
        groups.get(k).rows.push(x);
      }
      const buffer = await exportSlip({ title: "出库单", party: factory, date, maker: user.name, groups: [...groups.values()] });
      return { filename: safeName(`出库单-${factory || "未填工厂"}${date ? `-${date}` : ""}.xlsx`), buffer };
    },

    /** 采购入库台账（照参考表，一条一行）；contractId 给了只要这个季节的 */
    async receiptLedger(contractId) {
      const rows = purchaseOrders.receiptLedger(contractId);
      if (!rows.length) throw conflict("还没有入库的，没东西可导");
      return { filename: safeName(`采购入库-${seasonName(contractId)}.xlsx`), buffer: await exportLedger({ kind: "in", rows }) };
    },

    /** 采购出库台账（照参考表，一条一行）；contractId 给了只要这个季节的 */
    async outboundLedger(contractId) {
      const rows = stock.outboundLedger(contractId);
      if (!rows.length) throw conflict("还没有出库的，没东西可导");
      return { filename: safeName(`采购出库-${seasonName(contractId)}.xlsx`), buffer: await exportLedger({ kind: "out", rows }) };
    },

    /** 采购订单网页预览，跟导出的是同一份表格模型 */
    purchaseOrderSheet: (id) => ({ styles: CELL_STYLES, sheets: [buildPoSheet(purchaseOrders.exportContext(id)).toJSON()] }),

    async importTemplate() {
      return { filename: "ERP导入模板.xlsx", buffer: await exportImportTemplate() };
    },
  };
}

module.exports = { createExportService };
