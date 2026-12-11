"use strict";
// 采购合同（面料/辅料采购订单）的抬头读写；哪些物料行属于它存在 material_lines.po_id（追加单的物料行指原单）。
// 追加订单（ML001A）、锁住的明细、入库也存在这张表上。

function toOrder(r) {
  if (!r) return null;
  return {
    id: r.id, contractId: r.contract_id, poNo: r.po_no, supplier: r.supplier, contact: r.contact, delivery: r.delivery,
    owner: r.owner, orderDate: r.order_date, quality: r.quality, printNote: r.print_note, testNote: r.test_note,
    // 追加订单：baseId 是原单（链头）；frozen 是锁住时的明细（null = 实时算）
    baseId: r.base_id || null, frozen: r.frozen ? JSON.parse(r.frozen) : null,
    // 入库：日期、实收 [{ kind, name, color, unit, price, qty, checked }]（checked = 有人核对改过，页面上标「已校正」）
    receivedOn: r.received_on || "", received: JSON.parse(r.received || "[]"),
    // 入库单号（第一次入库时排，撤销入库也不收回）；出库单号 { 出库工厂: 号 }
    receiptNo: r.receipt_no || "", outNos: JSON.parse(r.out_nos || "{}"),
    createdAt: r.created_at, updatedAt: r.updated_at,
    contractNo: r.contract_no, salesperson: r.salesperson, customer: r.customer, // listAll 才带（所在订单的季节、业务员、客户）
  };
}

const FIELDS = ["po_no", "supplier", "contact", "delivery", "owner", "order_date", "quality", "print_note", "test_note"];
const values = (o) => [o.poNo, o.supplier, o.contact, o.delivery, o.owner, o.orderDate, o.quality, o.printNote, o.testNote];

function createPurchaseOrdersRepo(db) {
  return {
    byId: (id) => toOrder(db.prepare("SELECT * FROM purchase_orders WHERE id = ?").get(id)),

    listByContract: (contractId) =>
      db.prepare("SELECT * FROM purchase_orders WHERE contract_id = ? ORDER BY created_at, rowid").all(contractId).map(toOrder),

    /** 全部采购订单（采购入库、库存用），带所在订单的季节 */
    listAll: () => db.prepare(`SELECT p.*, c.contract_no, c.salesperson, c.customer FROM purchase_orders p JOIN contracts c ON c.id = p.contract_id
                               ORDER BY p.created_at, p.rowid`).all().map(toOrder),

    /** 一张原单和它的追加单，按建的先后 */
    chain: (rootId) => db.prepare("SELECT * FROM purchase_orders WHERE id = ? OR base_id = ? ORDER BY created_at, rowid").all(rootId, rootId).map(toOrder),

    setFrozen: (id, lines) => db.prepare("UPDATE purchase_orders SET frozen = ?, updated_at = ? WHERE id = ?")
      .run(lines ? JSON.stringify(lines) : null, Date.now(), id),

    setReceipt: (id, receivedOn, rows, receiptNo) => db.prepare("UPDATE purchase_orders SET received_on = ?, received = ?, receipt_no = ?, updated_at = ? WHERE id = ?")
      .run(receivedOn, JSON.stringify(rows), receiptNo, Date.now(), id),

    setOutNos: (id, nos) => db.prepare("UPDATE purchase_orders SET out_nos = ? WHERE id = ?").run(JSON.stringify(nos), id),

    /** 采购订单编号全公司一个流水，不分哪个订单都不能重（不分大小写）；返回占着这个编号的那张和它所在订单的季节 */
    byNo: (poNo, exceptId = "") => db.prepare(`SELECT p.id, p.contract_id AS contractId, c.contract_no AS contractNo FROM purchase_orders p JOIN contracts c ON c.id = p.contract_id
                                               WHERE p.po_no = ? COLLATE NOCASE AND p.id != ? LIMIT 1`).get(poNo, exceptId) || null,

    /** 最近建的一张原单（新建时接着它的编号、沿用它的条款；追加单 ML001A 不算，不然编号接不下去） */
    latest: () => toOrder(db.prepare("SELECT * FROM purchase_orders WHERE base_id IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get()),

    insert(o) {
      const now = Date.now();
      db.prepare(`INSERT INTO purchase_orders (id, contract_id, ${FIELDS.join(", ")}, base_id, created_by, created_at, updated_at)
                  VALUES (?, ?, ${FIELDS.map(() => "?").join(", ")}, ?, ?, ?, ?)`)
        .run(o.id, o.contractId, ...values(o), o.baseId || null, o.createdBy || null, now, now);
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
