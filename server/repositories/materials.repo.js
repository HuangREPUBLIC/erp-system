"use strict";
// 物料和各色组物料行的读写。保存货号时整批替换（删旧插新），在 service 的事务里调用。
// 物料 id 由 service 定好（尽量沿用原来的），采购订单靠「物料 id + 色组」认物料行。
// 出库（原来叫领料）分批存在 batches（JSON，每批可以带 src = 从哪张采购订单的库存出）；
// 老的 bolts/picked/extra_fee 几列写各批合计，读出来也带上（还开着旧页面的人看到的是合计）。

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
    roundQty: r.round_qty === null || r.round_qty === undefined ? null : !!r.round_qty,
    lines: [],
  };
}

const toLine = (r) => ({
  colorIdx: r.color_idx, poId: r.po_id || null, part: r.part, color: r.color, shade: r.shade, price: numOrNull(r.price), bolts: numOrNull(r.bolts),
  picked: numOrNull(r.picked), batches: JSON.parse(r.batches || "[]"), // 老的 extra_fee 列不再读：附加费用在 fee
  fee: numOrNull(r.fee), feeNote: r.fee_note || "",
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
                                 width, gsm, net_use, loss_rate, confirm_use, basis, in_bag_cost, in_box_cost, by_size, size_specs, size_spec_unit, round_qty)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const insL = db.prepare(`INSERT INTO material_lines (material_id, color_idx, po_id, part, color, shade, price, bolts, picked, extra_fee, batches, fee, fee_note)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const m of materials) {
        insM.run(m.id, styleId, m.seq, m.kind, m.label, m.part, m.supplier, m.name, m.unit,
          m.width, m.gsm, m.netUse, m.lossRate, m.confirmUse, m.basis,
          m.inBagCost ? 1 : 0, m.inBoxCost ? 1 : 0, m.bySize ? 1 : 0, JSON.stringify(m.sizeSpecs || {}), m.sizeSpecUnit || "",
          m.roundQty === null || m.roundQty === undefined ? null : m.roundQty ? 1 : 0);
        for (const l of m.lines) {
          const b = l.batches || [];
          insL.run(m.id, l.colorIdx, l.poId || null, l.part || "", l.color, l.shade, l.price,
            total(b, "bolts"), total(b, "picked"), total(b, "extraFee"), JSON.stringify(b), l.fee ?? null, l.feeNote || "");
        }
      }
    },

    /** 一个合同里所有物料行归哪张采购合同（采购合同勾选物料时用）；batches 是没解析的 JSON，用到再解析 */
    lineRefsByContract: (contractId) =>
      db.prepare(`SELECT s.id AS style_id, m.id AS material_id, m.kind, m.supplier, l.color_idx, l.po_id, l.batches
                  FROM material_lines l JOIN materials m ON m.id = l.material_id JOIN styles s ON s.id = m.style_id
                  WHERE s.contract_id = ?`).all(contractId)
        .map((r) => ({
          styleId: r.style_id, materialId: r.material_id, kind: r.kind, supplier: r.supplier, colorIdx: r.color_idx, poId: r.po_id,
          batches: r.batches || "[]",
        })),

    /** 一个订单里印花面料（颜色里没有 # 的）用过的颜色，用得多的在前（印花面料的颜色下拉，不进词库） */
    printColors: (contractId) =>
      db.prepare(`SELECT l.color FROM material_lines l JOIN materials m ON m.id = l.material_id JOIN styles s ON s.id = m.style_id
                  WHERE s.contract_id = ? AND m.kind = 'fabric' AND l.color <> '' AND l.color NOT LIKE '%#%' AND l.color NOT LIKE '%＃%'
                  GROUP BY l.color ORDER BY COUNT(*) DESC, MAX(l.rowid) DESC`).all(contractId).map((r) => r.color),

    /** 填过出库（领料）批次的物料行，带季节、货号、工厂（采购出库、库存用）；poIds 给了只要跟这几张采购合同有关的（归它们，或哪一批提到它们） */
    batchLines: (poIds) =>
      db.prepare(`SELECT c.id AS contract_id, c.contract_no, COALESCE(NULLIF(s.salesperson, ''), c.salesperson) AS salesperson, c.customer, s.id AS style_id, s.art_no, s.factory,
                         m.id AS material_id, m.kind, m.name, m.label, m.unit, m.gsm, m.supplier, l.color_idx, l.color, l.price, l.fee, l.fee_note, l.po_id, l.batches
                  FROM material_lines l JOIN materials m ON m.id = l.material_id JOIN styles s ON s.id = m.style_id
                  JOIN contracts c ON c.id = s.contract_id
                  WHERE m.kind <> 'labor' AND l.batches <> '[]'${poIds ? ` AND (l.po_id IN (SELECT value FROM json_each(?))
                    OR EXISTS (SELECT 1 FROM json_each(?) p WHERE instr(l.batches, p.value) > 0))` : ""}
                  ORDER BY c.created_at, s.art_no COLLATE NOCASE, s.seq, m.seq, COALESCE(l.color_idx, 0)`).all(...(poIds ? [JSON.stringify(poIds), JSON.stringify(poIds)] : []))
        .map((r) => ({
          contractId: r.contract_id, contractNo: r.contract_no, salesperson: r.salesperson, customer: r.customer,
          styleId: r.style_id, artNo: r.art_no, factory: r.factory, materialId: r.material_id, kind: r.kind, name: r.name || r.label, unit: r.unit, colorIdx: r.color_idx, color: r.color, price: numOrNull(r.price),
          gsm: numOrNull(r.gsm), supplier: r.supplier || "",
          poId: r.po_id || null, batches: JSON.parse(r.batches || "[]"), fee: numOrNull(r.fee), feeNote: r.fee_note || "",
        })),

    /** 一条物料行的出库批次、归哪张采购合同、所在货号 */
    lineBatches(materialId, colorIdx) {
      const r = db.prepare(`SELECT l.batches, l.po_id, m.style_id, m.unit, m.round_qty FROM material_lines l JOIN materials m ON m.id = l.material_id
                            WHERE l.material_id = ? AND l.color_idx IS ?`).get(materialId, colorIdx);
      return r ? { materialId, colorIdx, styleId: r.style_id, poId: r.po_id || null, batches: JSON.parse(r.batches || "[]"),
        unit: r.unit, roundQty: r.round_qty === null ? null : !!r.round_qty } : null;
    },

    /** 出库批次的 JSON 里有这段字的物料行（按退库单号、采购合同 id 找；要不要的调用的地方再细看） */
    linesWith: (text) => db.prepare(`SELECT l.material_id, l.color_idx, l.batches, l.po_id, m.style_id FROM material_lines l JOIN materials m ON m.id = l.material_id
                                     WHERE instr(l.batches, ?) > 0`).all(text)
      .map((r) => ({ materialId: r.material_id, colorIdx: r.color_idx, styleId: r.style_id, poId: r.po_id || null, batches: JSON.parse(r.batches) })),

    /** 改一条物料行的出库批次（入库带出库、采购出库页改数改日期）；老的合计几列一起改 */
    setLineBatches: (materialId, colorIdx, batches) =>
      db.prepare("UPDATE material_lines SET batches = ?, bolts = ?, picked = ?, extra_fee = ? WHERE material_id = ? AND color_idx IS ?")
        .run(JSON.stringify(batches), total(batches, "bolts"), total(batches, "picked"), total(batches, "extraFee"), materialId, colorIdx),

    setLinePo: (materialId, colorIdx, poId) =>
      db.prepare("UPDATE material_lines SET po_id = ? WHERE material_id = ? AND color_idx IS ?").run(poId, materialId, colorIdx),
  };
}

module.exports = { createMaterialsRepo };
