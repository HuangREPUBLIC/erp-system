"use strict";
// 采购合同（面料/辅料采购订单）的抬头读写；哪些物料行属于它存在 material_lines.po_id。

function toOrder(r) {
  if (!r) return null;
  return {
    id: r.id, contractId: r.contract_id, poNo: r.po_no, supplier: r.supplier, contact: r.contact, delivery: r.delivery,
    owner: r.owner, orderDate: r.order_date, quality: r.quality, printNote: r.print_note, testNote: r.test_note,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

const FIELDS = ["po_no", "supplier", "contact", "delivery", "owner", "order_date", "quality", "print_note", "test_note"];
const values = (o) => [o.poNo, o.supplier, o.contact, o.delivery, o.owner, o.orderDate, o.quality, o.printNote, o.testNote];

function createPurchaseOrdersRepo(db) {
  return {
    byId: (id) => toOrder(db.prepare("SELECT * FROM purchase_orders WHERE id = ?").get(id)),

    listByContract: (contractId) =>
      db.prepare("SELECT * FROM purchase_orders WHERE contract_id = ? ORDER BY created_at").all(contractId).map(toOrder),

    noTaken(contractId, poNo, exceptId = "") {
      return !!db.prepare("SELECT 1 FROM purchase_orders WHERE contract_id = ? AND po_no = ? AND id != ?").get(contractId, poNo, exceptId);
    },

    /** 推荐编号时用：别的合同里用过的也跳过（采购合同号是全公司一个流水） */
    noTakenAnywhere: (poNo) => !!db.prepare("SELECT 1 FROM purchase_orders WHERE po_no = ?").get(poNo),

    /** 最近建的一张（新建时接着它的编号、沿用它的条款） */
    latest: () => toOrder(db.prepare("SELECT * FROM purchase_orders ORDER BY created_at DESC, rowid DESC LIMIT 1").get()),

    /** 各供应商最近一次填的负责人，新建时自动带出 */
    contacts() {
      const out = {};
      for (const r of db.prepare("SELECT supplier, contact FROM purchase_orders WHERE contact <> '' ORDER BY updated_at").all()) {
        out[r.supplier] = r.contact;
      }
      return out;
    },

    insert(o) {
      const now = Date.now();
      db.prepare(`INSERT INTO purchase_orders (id, contract_id, ${FIELDS.join(", ")}, created_by, created_at, updated_at)
                  VALUES (?, ?, ${FIELDS.map(() => "?").join(", ")}, ?, ?, ?)`)
        .run(o.id, o.contractId, ...values(o), o.createdBy || null, now, now);
    },

    update(id, o) {
      db.prepare(`UPDATE purchase_orders SET ${FIELDS.map((f) => `${f} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
        .run(...values(o), Date.now(), id);
    },

    // 物料行的 po_id 由外键置空
    remove: (id) => db.prepare("DELETE FROM purchase_orders WHERE id = ?").run(id),
  };
}

module.exports = { createPurchaseOrdersRepo };
