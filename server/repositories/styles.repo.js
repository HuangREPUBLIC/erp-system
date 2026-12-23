"use strict";
// 货号主表、色组、各分数数量的读写。物料在 materials.repo。

function toStyle(r) {
  if (!r) return null;
  return {
    id: r.id, contractId: r.contract_id, seq: r.seq,
    category: r.category, artNo: r.art_no, modelNo: r.model_no, modelName: r.model_name,
    fabricDesc: r.fabric_desc, factory: r.factory, patternMaker: r.pattern_maker, composition: r.composition,
    salesperson: r.salesperson, compositionReal: r.composition_real,
    sizes: JSON.parse(r.sizes || "[]"),
    version: r.version, createdBy: r.created_by, updatedBy: r.updated_by, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function toSummary(r) {
  return {
    id: r.id, contractId: r.contract_id, seq: r.seq, artNo: r.art_no, modelNo: r.model_no, modelName: r.model_name,
    category: r.category, factory: r.factory, salesperson: r.salesperson,
    updatedAt: r.updated_at, updatedByName: r.editor_name || "",
    ...(r.suppliers === undefined ? {} : { suppliers: r.suppliers ? r.suppliers.split(",") : [] }), // 导出时按供应商挑货号
  };
}

function createStylesRepo(db) {
  return {
    byId: (id) => toStyle(db.prepare("SELECT * FROM styles WHERE id = ?").get(id)),

    summariesByContract: (contractId) =>
      db.prepare(`SELECT s.*, u.name AS editor_name,
                    (SELECT group_concat(DISTINCT m.supplier) FROM materials m WHERE m.style_id = s.id AND m.supplier <> '' AND m.kind <> 'labor') AS suppliers
                  FROM styles s LEFT JOIN users u ON u.id = s.updated_by
                  WHERE s.contract_id = ? ORDER BY s.art_no COLLATE NOCASE, s.seq, s.created_at`).all(contractId).map(toSummary),

    /** 一个订单的货号 id，跟 summariesByContract 一样的先后；poId 给了只要有物料行挂在这张采购合同（原单）上的 */
    idsByContract: (contractId, poId) =>
      (poId ? db.prepare(`SELECT id FROM styles WHERE contract_id = ?
                            AND id IN (SELECT m.style_id FROM material_lines l JOIN materials m ON m.id = l.material_id WHERE l.po_id = ?)
                          ORDER BY art_no COLLATE NOCASE, seq, created_at`).all(contractId, poId)
        : db.prepare("SELECT id FROM styles WHERE contract_id = ? ORDER BY art_no COLLATE NOCASE, seq, created_at").all(contractId)).map((r) => r.id),

    countByContract: (contractId) =>
      db.prepare("SELECT COUNT(*) AS n FROM styles WHERE contract_id = ?").get(contractId).n,

    /** 最近改过的货号（跨合同），首页「接着录」用 */
    listRecent: (limit) =>
      db.prepare(`SELECT s.*, c.contract_no, u.name AS editor_name FROM styles s
                  JOIN contracts c ON c.id = s.contract_id
                  LEFT JOIN users u ON u.id = s.updated_by
                  ORDER BY s.updated_at DESC LIMIT ?`).all(limit)
        .map((r) => ({ ...toSummary(r), contractNo: r.contract_no, updatedByName: r.editor_name || "" })),

    artNoTaken(contractId, artNo, exceptId = "") {
      return !!db.prepare("SELECT 1 FROM styles WHERE contract_id = ? AND art_no = ? AND id != ?").get(contractId, artNo, exceptId);
    },

    nextSeq: (contractId) =>
      db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM styles WHERE contract_id = ?").get(contractId).n,

    insert(s) {
      const now = Date.now();
      db.prepare(`INSERT INTO styles (id, contract_id, seq, category, art_no, model_no, model_name, fabric_desc, factory,
                    pattern_maker, composition, salesperson, composition_real, sizes, version, created_by, updated_by, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
        .run(s.id, s.contractId, s.seq, s.category || "", s.artNo, s.modelNo || "", s.modelName || "", s.fabricDesc || "",
          s.factory || "", s.patternMaker || "", s.composition || "", s.salesperson || "", s.compositionReal || "", JSON.stringify(s.sizes || []),
          s.createdBy || null, s.createdBy || null, now, now);
    },

    /** 改基本信息并把版本号 +1；版本号对不上（别人刚改过）返回 false */
    updateBase(id, s, expectVersion, userId) {
      const r = db.prepare(`UPDATE styles SET category = ?, art_no = ?, model_no = ?, model_name = ?, fabric_desc = ?,
                              factory = ?, pattern_maker = ?, composition = ?, salesperson = ?, composition_real = ?, sizes = ?,
                              version = version + 1, updated_by = ?, updated_at = ?
                            WHERE id = ? AND version = ?`)
        .run(s.category, s.artNo, s.modelNo, s.modelName, s.fabricDesc, s.factory, s.patternMaker, s.composition, s.salesperson, s.compositionReal,
          JSON.stringify(s.sizes), userId || null, Date.now(), id, expectVersion);
      return r.changes === 1;
    },

    remove: (id) => db.prepare("DELETE FROM styles WHERE id = ?").run(id),

    colors: (styleId) =>
      db.prepare("SELECT * FROM style_colors WHERE style_id = ? ORDER BY idx").all(styleId)
        .map((r) => ({ idx: r.idx, name: r.name, nameZh: r.name_zh, ratio: JSON.parse(r.ratio) })),

    replaceColors(styleId, colors) {
      db.prepare("DELETE FROM style_colors WHERE style_id = ?").run(styleId);
      const ins = db.prepare("INSERT INTO style_colors (style_id, idx, name, name_zh, ratio) VALUES (?, ?, ?, ?, ?)");
      for (const c of colors) ins.run(styleId, c.idx, c.name, c.nameZh || "", JSON.stringify(c.ratio));
    },

    /** 包装管理里的每种分数都带出来；这个货号没用到的 used=false（目标 0、数量空） */
    packings(styleId) {
      return db.prepare(`SELECT p.*, sp.style_id AS used, sp.target, sp.qty, sp.in_qty, sp.ship_qty FROM packings p
                         LEFT JOIN style_packings sp ON sp.packing_id = p.id AND sp.style_id = ?
                         ORDER BY p.seq`).all(styleId)
        .map((r) => ({
          packingId: r.id, seq: r.seq, name: r.name, code: r.code, pack: r.pack, mode: r.mode,
          used: !!r.used, target: r.target || 0, qty: r.qty ? JSON.parse(r.qty) : {},
          inQty: r.in_qty ? JSON.parse(r.in_qty) : {}, shipQty: r.ship_qty ? JSON.parse(r.ship_qty) : {},
        }));
    },

    /** 只存用到的分数 */
    replacePackings(styleId, list) {
      db.prepare("DELETE FROM style_packings WHERE style_id = ?").run(styleId);
      const ins = db.prepare("INSERT INTO style_packings (style_id, packing_id, target, qty, in_qty, ship_qty) VALUES (?, ?, ?, ?, ?, ?)");
      for (const p of list) {
        if (p.used) ins.run(styleId, p.packingId, p.target || 0, JSON.stringify(p.qty || {}), JSON.stringify(p.inQty || {}), JSON.stringify(p.shipQty || {}));
      }
    },

    /** 别处（采购订单）改了这个货号的数据：版本号 +1，开着这个货号的人保存时会被提示刷新，不会把改动盖掉 */
    bumpVersion: (id) => db.prepare("UPDATE styles SET version = version + 1 WHERE id = ?").run(id),
  };
}

module.exports = { createStylesRepo };
