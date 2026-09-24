"use strict";
// 货号主表读写（色组、分数数量、物料在 materials.repo 和本文件的子表函数里）。

function toSummary(r) {
  return {
    id: r.id, contractId: r.contract_id, seq: r.seq, artNo: r.art_no, modelNo: r.model_no, modelName: r.model_name,
    status: r.status, photoId: r.photo_id, updatedAt: r.updated_at,
  };
}

function createStylesRepo(db) {
  return {
    summariesByContract: (contractId) =>
      db.prepare("SELECT * FROM styles WHERE contract_id = ? ORDER BY seq, created_at").all(contractId).map(toSummary),

    /** 合同里待审核 + 已通过的货号数（大于 0 时合同的分数方案不能改） */
    countNonDraft: (contractId) =>
      db.prepare("SELECT COUNT(*) AS n FROM styles WHERE contract_id = ? AND status != 'draft'").get(contractId).n,
  };
}

module.exports = { createStylesRepo };
