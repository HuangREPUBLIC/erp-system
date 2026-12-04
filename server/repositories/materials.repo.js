"use strict";
// 物料和各色组物料行的读写。保存货号时整批替换（删旧插新），在 service 的事务里调用。
// 物料 id 由 service 定好（尽量沿用原来的），采购订单靠「物料 id + 色组」认物料行。
// 领料分批存在 batches（JSON）；老的 bolts/picked/extra_fee 几列写各批合计，读出来也带上（还开着旧页面的人看到的是合计）。

const numOrNull = (v) => (v === null || v === undefined ? null : v);
/** 各批某一项的合计；一批都没填返回 null */
const total = (batches, k) => batches.reduce((t, b) => (b[k] === null || b[k] === undefined ? t : (t || 0) + b[k]), null);

function toMaterial(r) {
  return {
    id: r.id, seq: r.seq, kind: r.kind, label: r.label, part: r.part,
    supplier: r.supplier, name: r.name, unit: r.unit, width: numOrNull(r.width), gsm: numOrNull(r.gsm),
    netUse: numOrNull(r.net_use), lossRate: r.loss_rate, confirmUse: numOrNull(r.confirm_use), basis: r.basis,
    inBagCost: !!r.in_bag_cost, inBoxCost: !!r.in_box_cost, bySize: !!r.by_size, sizeSpecs: JSON.parse(r.size_specs || "{}"),
    sizeSpecUnit: r.size_spec_unit || "",
    lines: [],
  };
}

const toLine = (r) => ({
  colorIdx: r.color_idx, poId: r.po_id || null, color: r.color, shade: r.shade, price: numOrNull(r.price), bolts: numOrNull(r.bolts),
  picked: numOrNull(r.picked), extraFee: numOrNull(r.extra_fee), batches: JSON.parse(r.batches || "[]"),
});

function createMaterialsRepo(db) {
  return {
    listByStyle(styleId) {
      const mats = db.prepare("SELECT * FROM materials WHERE style_id = ? ORDER BY seq").all(styleId).map(toMaterial);
      if (!mats.length) return mats;
      const byId = new Map(mats.map((m) => [m.id, m]));
      const lines = db.prepare(`SELECT l.* FROM material_lines l JOIN materials m ON m.id = l.material_id
                                WHERE m.style_id = ? ORDER BY l.material_id, COALESCE(l.color_idx, 0)`).all(styleId);
      for (const l of lines) byId.get(l.material_id).lines.push(toLine(l));
      return mats;
    },

    idsByStyle: (styleId) => db.prepare("SELECT id FROM materials WHERE style_id = ?").all(styleId).map((r) => r.id),

    idTaken: (id) => !!db.prepare("SELECT 1 FROM materials WHERE id = ?").get(id),

    replaceAll(styleId, materials) {
      db.prepare("DELETE FROM materials WHERE style_id = ?").run(styleId);
      const insM = db.prepare(`INSERT INTO materials (id, style_id, seq, kind, label, part, supplier, name, unit,
                                 width, gsm, net_use, loss_rate, confirm_use, basis, in_bag_cost, in_box_cost, by_size, size_specs, size_spec_unit)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const insL = db.prepare(`INSERT INTO material_lines (material_id, color_idx, po_id, color, shade, price, bolts, picked, extra_fee, batches)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const m of materials) {
        insM.run(m.id, styleId, m.seq, m.kind, m.label, m.part, m.supplier, m.name, m.unit,
          m.width, m.gsm, m.netUse, m.lossRate, m.confirmUse, m.basis,
          m.inBagCost ? 1 : 0, m.inBoxCost ? 1 : 0, m.bySize ? 1 : 0, JSON.stringify(m.sizeSpecs || {}), m.sizeSpecUnit || "");
        for (const l of m.lines) {
          const b = l.batches || [];
          insL.run(m.id, l.colorIdx, l.poId || null, l.color, l.shade, l.price,
            total(b, "bolts"), total(b, "picked"), total(b, "extraFee"), JSON.stringify(b));
        }
      }
    },

    /** 一个合同里所有物料行归哪张采购合同（采购合同勾选物料时用） */
    lineRefsByContract: (contractId) =>
      db.prepare(`SELECT s.id AS style_id, m.id AS material_id, m.kind, m.supplier, l.color_idx, l.po_id
                  FROM material_lines l JOIN materials m ON m.id = l.material_id JOIN styles s ON s.id = m.style_id
                  WHERE s.contract_id = ?`).all(contractId)
        .map((r) => ({ styleId: r.style_id, materialId: r.material_id, kind: r.kind, supplier: r.supplier, colorIdx: r.color_idx, poId: r.po_id })),

    setLinePo: (materialId, colorIdx, poId) =>
      db.prepare("UPDATE material_lines SET po_id = ? WHERE material_id = ? AND color_idx IS ?").run(poId, materialId, colorIdx),
  };
}

module.exports = { createMaterialsRepo };
