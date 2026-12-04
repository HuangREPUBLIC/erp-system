"use strict";
// 款式图：图片字节存在 style_images.data（BLOB），列表只读宽高，不读图。

function createImagesRepo(db) {
  return {
    listByStyle: (styleId) =>
      db.prepare("SELECT id, width, height FROM style_images WHERE style_id = ? ORDER BY seq, created_at").all(styleId)
        .map((r) => ({ id: r.id, width: r.width, height: r.height })),

    /** 导出 Excel 用：带图片字节 */
    listWithData: (styleId) =>
      db.prepare("SELECT id, width, height, data FROM style_images WHERE style_id = ? ORDER BY seq, created_at").all(styleId)
        .map((r) => ({ id: r.id, width: r.width, height: r.height, data: Buffer.from(r.data) })),

    data(id) {
      const r = db.prepare("SELECT data FROM style_images WHERE id = ?").get(id);
      return r ? Buffer.from(r.data) : null;
    },

    styleOf: (id) => (db.prepare("SELECT style_id FROM style_images WHERE id = ?").get(id) || {}).style_id || null,

    count: (styleId) => db.prepare("SELECT COUNT(*) AS n FROM style_images WHERE style_id = ?").get(styleId).n,

    insert(img) {
      const seq = db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM style_images WHERE style_id = ?").get(img.styleId).n;
      db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, created_by, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(img.id, img.styleId, seq, img.width, img.height, img.data, img.createdBy || null, Date.now());
    },

    /** 复制货号时图片一起复制（新 id） */
    copyAll(fromStyleId, toStyleId, newId) {
      const ids = db.prepare("SELECT id FROM style_images WHERE style_id = ? ORDER BY seq").all(fromStyleId);
      const ins = db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, created_by, created_at)
                              SELECT ?, ?, seq, width, height, data, created_by, created_at FROM style_images WHERE id = ?`);
      for (const { id } of ids) ins.run(newId(), toStyleId, id);
    },

    remove: (id) => db.prepare("DELETE FROM style_images WHERE id = ?").run(id),
  };
}

module.exports = { createImagesRepo };
