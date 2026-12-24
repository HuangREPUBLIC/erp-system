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
    // 分批入库 [{ date, rows: [{ kind, name, color, unit, price, qty, checked, … }] }]（checked = 点过保存）；老的 received_on / received 列 v12 搬过来了，不再读
    receipts: JSON.parse(r.receipts || "[]"),
    // 冲（退回供应商）[{ no, date, rows: [{ kind, name, color, unit, styleId, artNo, price, qty, sizes }] }]，数记正的
    backs: JSON.parse(r.backs || "[]"),
    // 入库单号（第一次入库时排，撤销入库也不收回）；出库单号 { 出库工厂: 号 }
    receiptNo: r.receipt_no || "", outNos: JSON.parse(r.out_nos || "{}"),
    createdAt: r.created_at, updatedAt: r.updated_at,
    contractNo: r.contract_no, salesperson: r.salesperson, customer: r.customer, // listAll 才带（所在订单的季节、业务员、客户）
  };
}

const FIELDS = ["po_no", "supplier", "contact", "delivery", "owner", "order_date", "quality", "print_note", "test_note"];
const values = (o) => [o.poNo, o.supplier, o.contact, o.delivery, o.owner, o.orderDate, o.quality, o.printNote, o.testNote];
const WITH_CONTRACT = "SELECT p.*, c.contract_no, c.salesperson, c.customer FROM purchase_orders p JOIN contracts c ON c.id = p.contract_id";

function createPurchaseOrdersRepo(db) {
  return {
    byId: (id) => toOrder(db.prepare("SELECT * FROM purchase_orders WHERE id = ?").get(id)),

    listByContract: (contractId) =>
      db.prepare("SELECT * FROM purchase_orders WHERE contract_id = ? ORDER BY created_at, rowid").all(contractId).map(toOrder),

    /** 一个订单里的采购合同 { id: 编号 }；只要编号的地方用（listByContract 要把每张的入库、锁住的明细都解析一遍） */
    nosByContract: (contractId) => Object.fromEntries(
      db.prepare("SELECT id, po_no FROM purchase_orders WHERE contract_id = ? ORDER BY created_at, rowid").all(contractId).map((r) => [r.id, r.po_no])),

    /** 全部采购合同 id → 原单 id */
    roots: () => new Map(db.prepare("SELECT id, base_id FROM purchase_orders").all().map((r) => [r.id, r.base_id || r.id])),

    /** 一张采购合同的原单 id（自己就是原单返回自己），没有这张返回 null */
    rootOf(id) {
      const r = db.prepare("SELECT COALESCE(base_id, id) AS root FROM purchase_orders WHERE id = ?").get(id);
      return r ? r.root : null;
    },

    /** 一个季节的出库跟哪几张原单有关：自己的，加上它的货号用了人家库存的（出库批次里的 src） */
    rootsUsedBy: (contractId) =>
      db.prepare(`SELECT COALESCE(base_id, id) AS root FROM purchase_orders WHERE contract_id = ?
                  UNION
                  SELECT COALESCE(p.base_id, p.id) FROM styles s JOIN materials m ON m.style_id = s.id JOIN material_lines l ON l.material_id = m.id
                    JOIN json_each(l.batches) b JOIN purchase_orders p ON p.id = json_extract(b.value, '$.src')
                  WHERE s.contract_id = ? AND instr(l.batches, '"src":') > 0`).all(contractId, contractId).map((r) => r.root),

    /** 全部采购订单（采购入库、库存用），带所在订单的季节；contractId 给了只要这个订单的 */
    listAll: (contractId) => db.prepare(`${WITH_CONTRACT} WHERE ? = '' OR p.contract_id = ? ORDER BY p.created_at, p.rowid`).all(contractId || "", contractId || "").map(toOrder),

    /** 这几张原单和它们的追加单，字段同 listAll */
    chains: (roots) => db.prepare(`${WITH_CONTRACT} WHERE COALESCE(p.base_id, p.id) IN (SELECT value FROM json_each(?)) ORDER BY p.created_at, p.rowid`).all(JSON.stringify(roots)).map(toOrder),

    /** 一张原单和它的追加单，按建的先后 */
    chain: (rootId) => db.prepare("SELECT * FROM purchase_orders WHERE id = ? OR base_id = ? ORDER BY created_at, rowid").all(rootId, rootId).map(toOrder),

    setFrozen: (id, lines) => db.prepare("UPDATE purchase_orders SET frozen = ?, updated_at = ? WHERE id = ?")
      .run(lines ? JSON.stringify(lines) : null, Date.now(), id),

    setReceipts: (id, receipts, receiptNo) => db.prepare("UPDATE purchase_orders SET receipts = ?, receipt_no = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(receipts), receiptNo, Date.now(), id),

    setBacks: (id, backs) => db.prepare("UPDATE purchase_orders SET backs = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(backs), Date.now(), id),

    setOutNos: (id, nos) => db.prepare("UPDATE purchase_orders SET out_nos = ? WHERE id = ?").run(JSON.stringify(nos), id),

    /** 合同号在一个季节里不重（不分大小写），别的季节可以同号；返回这个季节里占着这个号的那张 */
    byNo: (contractId, poNo, exceptId = "") => db.prepare("SELECT id FROM purchase_orders WHERE contract_id = ? AND po_no = ? COLLATE NOCASE AND id != ? LIMIT 1")
      .get(contractId, poNo, exceptId) || null,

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
