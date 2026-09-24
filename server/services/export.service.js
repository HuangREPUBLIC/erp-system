"use strict";
// 导出：只有已通过审核的货号能导出（没审核的数据不能流到工厂）。
const { conflict } = require("../errors");
const { computeStyle } = require("../../shared/calc");
const { exportStyle } = require("../exporters/style-export");
const { exportContract } = require("../exporters/contract-export");

// 文件名里不能有的字符换成 -
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\r\n]/g, "-").trim();

function createExportService({ repos, styles: stylesService, contracts: contractsService }) {
  const { oplog } = repos;

  function ctxOf(id) {
    const doc = stylesService.loadDoc(id);
    return { contract: repos.contracts.byId(doc.contractId), doc, computed: computeStyle(doc) };
  }

  return {
    async style(id, user) {
      const s = stylesService.mustGet(id);
      if (s.status !== "approved") throw conflict("只有审核通过的货号才能导出");
      const ctx = ctxOf(id);
      const buffer = await exportStyle(ctx);
      oplog.add({ contractId: s.contractId, styleId: id, user, action: "导出", detail: "三张表" });
      return { filename: safeName(`${ctx.contract.contractNo}-${s.artNo}-三张表.xlsx`), buffer };
    },

    async contract(id, user) {
      const contract = contractsService.mustGet(id);
      const all = repos.styles.summariesByContract(id);
      const approved = all.filter((s) => s.status === "approved");
      if (!approved.length) throw conflict("这个合同还没有审核通过的货号");
      const buffer = await exportContract(approved.map((s) => ctxOf(s.id)));
      oplog.add({ contractId: id, user, action: "导出合同", detail: `${approved.length} 个货号` });
      return { filename: safeName(`${contract.contractNo}-合同.xlsx`), buffer, skipped: all.length - approved.length };
    },
  };
}

module.exports = { createExportService };
