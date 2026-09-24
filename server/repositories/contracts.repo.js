"use strict";
// 合同表读写；列表顺带统计每个合同的货号数和各状态数。

function toContract(r) {
  if (!r) return null;
  return {
    id: r.id, contractNo: r.contract_no, customer: r.customer, salesperson: r.salesperson, remark: r.remark,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

// LIKE 里的 % _ 当普通字符搜
const likeOf = (q) => `%${String(q).replace(/[\\%_]/g, (ch) => "\\" + ch)}%`;

function createContractsRepo(db) {
  return {
    byId: (id) => toContract(db.prepare("SELECT * FROM contracts WHERE id = ?").get(id)),
    byNo: (no) => toContract(db.prepare("SELECT * FROM contracts WHERE contract_no = ?").get(no)),

    list(q) {
      const kw = String(q || "").trim();
      const rows = db.prepare(`
        SELECT c.*,
               COUNT(s.id) AS style_count,
               COALESCE(SUM(s.status = 'draft'), 0) AS n_draft,
               COALESCE(SUM(s.status = 'pending'), 0) AS n_pending,
               COALESCE(SUM(s.status = 'approved'), 0) AS n_approved
        FROM contracts c
        LEFT JOIN styles s ON s.contract_id = c.id
        WHERE ? = ''
           OR c.contract_no LIKE ? ESCAPE '\\' OR c.customer LIKE ? ESCAPE '\\'
           OR EXISTS (SELECT 1 FROM styles x WHERE x.contract_id = c.id
                      AND (x.art_no LIKE ? ESCAPE '\\' OR x.model_no LIKE ? ESCAPE '\\'))
        GROUP BY c.id
        ORDER BY c.updated_at DESC
      `).all(kw, likeOf(kw), likeOf(kw), likeOf(kw), likeOf(kw));
      return rows.map((r) => ({
        ...toContract(r),
        styleCount: r.style_count,
        counts: { draft: r.n_draft, pending: r.n_pending, approved: r.n_approved },
      }));
    },

    insert(c) {
      const now = Date.now();
      db.prepare(`INSERT INTO contracts (id, contract_no, customer, salesperson, remark, created_by, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(c.id, c.contractNo, c.customer, c.salesperson, c.remark, c.createdBy, now, now);
    },

    update(id, c) {
      db.prepare("UPDATE contracts SET contract_no = ?, customer = ?, salesperson = ?, remark = ?, updated_at = ? WHERE id = ?")
        .run(c.contractNo, c.customer, c.salesperson, c.remark, Date.now(), id);
    },

    /** 合同下任何货号变动时调用，列表按最近改动排序 */
    touch: (id) => db.prepare("UPDATE contracts SET updated_at = ? WHERE id = ?").run(Date.now(), id),

    remove: (id) => db.prepare("DELETE FROM contracts WHERE id = ?").run(id),
  };
}

module.exports = { createContractsRepo };
