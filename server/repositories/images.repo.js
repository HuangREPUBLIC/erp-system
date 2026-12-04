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

    /** 小图；以前传的没有小图，给原图 */
    thumb(id) {
      const r = db.prepare("SELECT COALESCE(thumb, data) AS b FROM style_images WHERE id = ?").get(id);
      return r ? Buffer.from(r.b) : null;
    },

    /** 列表用：每个货号的图片 id（按顺序，第一张当头像） */
    idsByStyles(styleIds) {
      const map = new Map(styleIds.map((id) => [id, []]));
      if (!styleIds.length) return map;
      const rows = db.prepare(`SELECT style_id, id FROM style_images WHERE style_id IN (SELECT value FROM json_each(?))
                               ORDER BY seq, created_at`).all(JSON.stringify(styleIds));
      for (const r of rows) map.get(r.style_id).push(r.id);
      return map;
    },

    styleOf: (id) => (db.prepare("SELECT style_id FROM style_images WHERE id = ?").get(id) || {}).style_id || null,

    count: (styleId) => db.prepare("SELECT COUNT(*) AS n FROM style_images WHERE style_id = ?").get(styleId).n,

    insert(img) {
      const seq = db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM style_images WHERE style_id = ?").get(img.styleId).n;
      db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, thumb, created_by, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(img.id, img.styleId, seq, img.width, img.height, img.data, img.thumb || null, img.createdBy || null, Date.now());
    },

    /** 复制货号时图片一起复制（新 id） */
    copyAll(fromStyleId, toStyleId, newId) {
      const ids = db.prepare("SELECT id FROM style_images WHERE style_id = ? ORDER BY seq").all(fromStyleId);
      const ins = db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, thumb, created_by, created_at)
                              SELECT ?, ?, seq, width, height, data, thumb, created_by, created_at FROM style_images WHERE id = ?`);
      for (const { id } of ids) ins.run(newId(), toStyleId, id);
    },

    remove: (id) => db.prepare("DELETE FROM style_images WHERE id = ?").run(id),
  };
}

module.exports = { createImagesRepo };
