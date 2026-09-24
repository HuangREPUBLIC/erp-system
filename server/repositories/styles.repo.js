"use strict";
// 货号主表、色组、各分数数量的读写。物料在 materials.repo。

function toStyle(r) {
  if (!r) return null;
  return {
    id: r.id, contractId: r.contract_id, seq: r.seq,
    category: r.category, artNo: r.art_no, modelNo: r.model_no, modelName: r.model_name,
    fabricDesc: r.fabric_desc, factory: r.factory, patternMaker: r.pattern_maker, composition: r.composition,
    sizes: JSON.parse(r.sizes || "[]"),
    status: r.status, rejectReason: r.reject_reason,
    submittedBy: r.submitted_by, submittedAt: r.submitted_at, reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at,
    version: r.version, createdBy: r.created_by, updatedBy: r.updated_by, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function toSummary(r) {
  return {
    id: r.id, contractId: r.contract_id, seq: r.seq, artNo: r.art_no, modelNo: r.model_no, modelName: r.model_name,
    status: r.status, updatedAt: r.updated_at,
  };
}

function createStylesRepo(db) {
  return {
    byId: (id) => toStyle(db.prepare("SELECT * FROM styles WHERE id = ?").get(id)),

    summariesByContract: (contractId) =>
      db.prepare("SELECT * FROM styles WHERE contract_id = ? ORDER BY seq, created_at").all(contractId).map(toSummary),

    /** 合同里待审核 + 已通过的货号数（大于 0 时合同的分数方案不能改） */
    countNonDraft: (contractId) =>
      db.prepare("SELECT COUNT(*) AS n FROM styles WHERE contract_id = ? AND status != 'draft'").get(contractId).n,

    /** 最近改过的草稿（跨合同），首页「接着录」用 */
    listRecentDrafts: (limit) =>
      db.prepare(`SELECT s.*, c.contract_no, u.name AS editor_name FROM styles s
                  JOIN contracts c ON c.id = s.contract_id
                  LEFT JOIN users u ON u.id = s.updated_by
                  WHERE s.status = 'draft' ORDER BY s.updated_at DESC LIMIT ?`).all(limit)
        .map((r) => ({ ...toSummary(r), contractNo: r.contract_no, updatedByName: r.editor_name || "", rejectReason: r.reject_reason })),

    /** 所有待审核货号，先提交的在前 */
    listPending: () =>
      db.prepare(`SELECT s.*, c.contract_no, u.name AS submitter_name FROM styles s
                  JOIN contracts c ON c.id = s.contract_id
                  LEFT JOIN users u ON u.id = s.submitted_by
                  WHERE s.status = 'pending' ORDER BY s.submitted_at ASC`).all()
        .map((r) => ({ ...toSummary(r), contractNo: r.contract_no, submittedByName: r.submitter_name || "", submittedAt: r.submitted_at })),

    artNoTaken(contractId, artNo, exceptId = "") {
      return !!db.prepare("SELECT 1 FROM styles WHERE contract_id = ? AND art_no = ? AND id != ?").get(contractId, artNo, exceptId);
    },

    nextSeq: (contractId) =>
      db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM styles WHERE contract_id = ?").get(contractId).n,

    insert(s) {
      const now = Date.now();
      db.prepare(`INSERT INTO styles (id, contract_id, seq, category, art_no, model_no, model_name, fabric_desc, factory,
                    pattern_maker, composition, sizes, status, version, created_by, updated_by, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?)`)
        .run(s.id, s.contractId, s.seq, s.category || "", s.artNo, s.modelNo || "", s.modelName || "", s.fabricDesc || "",
          s.factory || "", s.patternMaker || "", s.composition || "", JSON.stringify(s.sizes || []),
          s.createdBy || null, s.createdBy || null, now, now);
    },

    /** 改基本信息并把版本号 +1；版本号对不上（别人刚改过）返回 false */
    updateBase(id, s, expectVersion, userId) {
      const r = db.prepare(`UPDATE styles SET category = ?, art_no = ?, model_no = ?, model_name = ?, fabric_desc = ?,
                              factory = ?, pattern_maker = ?, composition = ?, sizes = ?,
                              version = version + 1, updated_by = ?, updated_at = ?
                            WHERE id = ? AND version = ?`)
        .run(s.category, s.artNo, s.modelNo, s.modelName, s.fabricDesc, s.factory, s.patternMaker, s.composition,
          JSON.stringify(s.sizes), userId || null, Date.now(), id, expectVersion);
      return r.changes === 1;
    },

    /** 改审核状态相关字段并把版本号 +1；版本号对不上返回 false */
    updateStatus(id, patch, expectVersion) {
      const r = db.prepare(`UPDATE styles SET status = ?, reject_reason = ?, submitted_by = ?, submitted_at = ?,
                              reviewed_by = ?, reviewed_at = ?, version = version + 1, updated_at = ?
                            WHERE id = ? AND version = ?`)
        .run(patch.status, patch.rejectReason ?? null, patch.submittedBy ?? null, patch.submittedAt ?? null,
          patch.reviewedBy ?? null, patch.reviewedAt ?? null, Date.now(), id, expectVersion);
      return r.changes === 1;
    },

    remove: (id) => db.prepare("DELETE FROM styles WHERE id = ?").run(id),

    colors: (styleId) =>
      db.prepare("SELECT * FROM style_colors WHERE style_id = ? ORDER BY idx").all(styleId)
        .map((r) => ({ idx: r.idx, name: r.name, ratio: JSON.parse(r.ratio), extraCut: r.extra_cut })),

    replaceColors(styleId, colors) {
      db.prepare("DELETE FROM style_colors WHERE style_id = ?").run(styleId);
      const ins = db.prepare("INSERT INTO style_colors (style_id, idx, name, ratio, extra_cut) VALUES (?, ?, ?, ?, ?)");
      for (const c of colors) ins.run(styleId, c.idx, c.name, JSON.stringify(c.ratio), c.extraCut);
    },

    /** 合同的每种分数都带出来：货号没填过的按空（目标 0、数量空） */
    packings(styleId, contractId) {
      return db.prepare(`SELECT p.*, sp.target, sp.qty FROM packings p
                         LEFT JOIN style_packings sp ON sp.packing_id = p.id AND sp.style_id = ?
                         WHERE p.contract_id = ? ORDER BY p.seq`).all(styleId, contractId)
        .map((r) => ({
          packingId: r.id, seq: r.seq, name: r.name, code: r.code, pack: r.pack, mode: r.mode,
          target: r.target || 0, qty: r.qty ? JSON.parse(r.qty) : {},
        }));
    },

    replacePackings(styleId, list) {
      db.prepare("DELETE FROM style_packings WHERE style_id = ?").run(styleId);
      const ins = db.prepare("INSERT INTO style_packings (style_id, packing_id, target, qty) VALUES (?, ?, ?, ?)");
      for (const p of list) ins.run(styleId, p.packingId, p.target || 0, JSON.stringify(p.qty || {}));
    },
  };
}

module.exports = { createStylesRepo };
