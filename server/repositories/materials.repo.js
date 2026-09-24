"use strict";
// 物料和各色组物料行的读写。保存货号时整批替换（删旧插新），在 service 的事务里调用。
const { uid } = require("../utils/ids");

const numOrNull = (v) => (v === null || v === undefined ? null : v);

function toMaterial(r) {
  return {
    id: r.id, seq: r.seq, kind: r.kind, purchaseNo: r.purchase_no, label: r.label, part: r.part,
    supplier: r.supplier, name: r.name, unit: r.unit, width: numOrNull(r.width), gsm: numOrNull(r.gsm),
    netUse: numOrNull(r.net_use), lossRate: r.loss_rate, confirmUse: numOrNull(r.confirm_use), basis: r.basis,
    inBagCost: !!r.in_bag_cost, inBoxCost: !!r.in_box_cost, bySize: !!r.by_size, photoId: r.photo_id,
    lines: [],
  };
}

const toLine = (r) => ({
  colorIdx: r.color_idx, color: r.color, shade: r.shade, price: numOrNull(r.price), bolts: numOrNull(r.bolts),
  picked: numOrNull(r.picked), extraFee: numOrNull(r.extra_fee),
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

    replaceAll(styleId, materials) {
      db.prepare("DELETE FROM materials WHERE style_id = ?").run(styleId);
      const insM = db.prepare(`INSERT INTO materials (id, style_id, seq, kind, purchase_no, label, part, supplier, name, unit,
                                 width, gsm, net_use, loss_rate, confirm_use, basis, in_bag_cost, in_box_cost, by_size, photo_id)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const insL = db.prepare(`INSERT INTO material_lines (material_id, color_idx, color, shade, price, bolts, picked, extra_fee)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const m of materials) {
        const id = uid();
        insM.run(id, styleId, m.seq, m.kind, m.purchaseNo, m.label, m.part, m.supplier, m.name, m.unit,
          m.width, m.gsm, m.netUse, m.lossRate, m.confirmUse, m.basis,
          m.inBagCost ? 1 : 0, m.inBoxCost ? 1 : 0, m.bySize ? 1 : 0, m.photoId);
        for (const l of m.lines) {
          insL.run(id, l.colorIdx, l.color, l.shade, l.price, l.bolts, l.picked, l.extraFee);
        }
      }
    },
  };
}

module.exports = { createMaterialsRepo };
