"use strict";
// 订单（库里叫 contracts）表读写；列表顺带统计每个订单的货号数。updated_by 是最后改动的人（订单页「最近改动」显示）。

function toContract(r) {
  if (!r) return null;
  return {
    id: r.id, contractNo: r.contract_no, customer: r.customer, salesperson: r.salesperson,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    updatedBy: r.updated_by || null, updatedByName: r.editor_name || "",
    prevTotal: r.prev_total ?? null, // 手填的上一季总件数（系统里没有上一季时算「较上季」用）
  };
}

// LIKE 里的 % _ 当普通字符搜
const likeOf = (q) => `%${String(q).replace(/[\\%_]/g, (ch) => "\\" + ch)}%`;
const WITH_EDITOR = "SELECT c.*, u.name AS editor_name FROM contracts c LEFT JOIN users u ON u.id = c.updated_by";

function createContractsRepo(db) {
  return {
    byId: (id) => toContract(db.prepare(`${WITH_EDITOR} WHERE c.id = ?`).get(id)),
    byNo: (no) => toContract(db.prepare(`${WITH_EDITOR} WHERE c.contract_no = ?`).get(no)),

    list(q) {
      const kw = String(q || "").trim();
      const rows = db.prepare(`
        SELECT c.*, u.name AS editor_name, COUNT(s.id) AS style_count
        FROM contracts c
        LEFT JOIN users u ON u.id = c.updated_by
        LEFT JOIN styles s ON s.contract_id = c.id
        WHERE ? = ''
           OR c.contract_no LIKE ? ESCAPE '\\' OR c.customer LIKE ? ESCAPE '\\'
           OR EXISTS (SELECT 1 FROM styles x WHERE x.contract_id = c.id
                      AND (x.art_no LIKE ? ESCAPE '\\' OR x.model_no LIKE ? ESCAPE '\\'))
        GROUP BY c.id
        ORDER BY c.updated_at DESC
      `).all(kw, likeOf(kw), likeOf(kw), likeOf(kw), likeOf(kw));
      return rows.map((r) => ({ ...toContract(r), styleCount: r.style_count }));
    },

    insert(c) {
      const now = Date.now();
      db.prepare(`INSERT INTO contracts (id, contract_no, customer, salesperson, prev_total, created_by, updated_by, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(c.id, c.contractNo, c.customer, c.salesperson, c.prevTotal, c.createdBy, c.createdBy, now, now);
    },

    update(id, c, userId) {
      db.prepare("UPDATE contracts SET contract_no = ?, customer = ?, salesperson = ?, prev_total = ?, updated_by = ?, updated_at = ? WHERE id = ?")
        .run(c.contractNo, c.customer, c.salesperson, c.prevTotal, userId || null, Date.now(), id);
    },

    /** 订单下任何货号、采购订单变动时调用：列表按最近改动排序，订单页显示是谁改的 */
    touch: (id, userId) => db.prepare("UPDATE contracts SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?")
      .run(Date.now(), userId || null, id),

    remove: (id) => db.prepare("DELETE FROM contracts WHERE id = ?").run(id),
  };
}

module.exports = { createContractsRepo };
