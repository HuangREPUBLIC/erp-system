"use strict";
// 导出：单个货号三张表、整个合同（总表 + 各货号三张表），随时可导。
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
      const ctx = ctxOf(id);
      const buffer = await exportStyle(ctx);
      oplog.add({ contractId: s.contractId, styleId: id, user, action: "导出", detail: "三张表" });
      return { filename: safeName(`${ctx.contract.contractNo}-${s.artNo}-三张表.xlsx`), buffer };
    },

    async contract(id, user) {
      const contract = contractsService.mustGet(id);
      const all = repos.styles.summariesByContract(id);
      if (!all.length) throw conflict("这个合同还没有货号");
      const buffer = await exportContract(all.map((s) => ctxOf(s.id)));
      oplog.add({ contractId: id, user, action: "导出合同", detail: `${all.length} 个货号` });
      return { filename: safeName(`${contract.contractNo}-合同.xlsx`), buffer };
    },
  };
}

module.exports = { createExportService };
