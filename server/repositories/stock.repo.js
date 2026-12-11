"use strict";
// 库存管理的盘点（stock_fixes）：每次记改前、改后；用 item_key（[原单 id, 类别, 名称, 颜色, 单位] 的 JSON）认。

function createStockRepo(db) {
  return {
    /** 全部修正记录，带修改人姓名，最近的在前 */
    fixes: () => db.prepare(`SELECT f.*, u.name AS user_name FROM stock_fixes f LEFT JOIN users u ON u.id = f.created_by
                             ORDER BY f.id DESC`).all()
      .map((r) => ({ key: r.item_key, before: r.qty_before, after: r.qty_after, userName: r.user_name || "", at: r.created_at })),

    addFix: ({ key, before, after, userId }) =>
      db.prepare("INSERT INTO stock_fixes (item_key, qty_before, qty_after, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(key, before, after, userId || null, Date.now()),
  };
}

module.exports = { createStockRepo };
