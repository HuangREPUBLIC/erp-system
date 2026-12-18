"use strict";
// 款式图：图片字节存在 style_images.data（BLOB），列表只读宽高，不读图。

function createImagesRepo(db) {
  return {
    listByStyle: (styleId) =>
      db.prepare("SELECT id, width, height FROM style_images WHERE style_id = ? AND material_id IS NULL ORDER BY seq, created_at").all(styleId)
        .map((r) => ({ id: r.id, width: r.width, height: r.height })),

    /** 导出 Excel 用：带图片字节 */
    listWithData: (styleId) =>
      db.prepare("SELECT id, width, height, data FROM style_images WHERE style_id = ? AND material_id IS NULL ORDER BY seq, created_at").all(styleId)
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
      const rows = db.prepare(`SELECT style_id, id FROM style_images WHERE style_id IN (SELECT value FROM json_each(?)) AND material_id IS NULL
                               ORDER BY seq, created_at`).all(JSON.stringify(styleIds));
      for (const r of rows) map.get(r.style_id).push(r.id);
      return map;
    },

    styleOf: (id) => (db.prepare("SELECT style_id FROM style_images WHERE id = ?").get(id) || {}).style_id || null,

    count: (styleId) => db.prepare("SELECT COUNT(*) AS n FROM style_images WHERE style_id = ? AND material_id IS NULL").get(styleId).n,

    /** 这个货号各条物料的图：物料 id → { id, width, height } */
    materialImages: (styleId) => Object.fromEntries(db.prepare("SELECT material_id, id, width, height FROM style_images WHERE style_id = ? AND material_id IS NOT NULL")
      .all(styleId).map((r) => [r.material_id, { id: r.id, width: r.width, height: r.height }])),

    /** 物料删掉了，它的图也删（物料保存后调） */
    pruneMaterialImages(styleId) {
      db.prepare(`DELETE FROM style_images WHERE style_id = ? AND material_id IS NOT NULL
                  AND material_id NOT IN (SELECT id FROM materials WHERE style_id = ?)`).run(styleId, styleId);
    },

    removeMaterialImage: (styleId, materialId) => db.prepare("DELETE FROM style_images WHERE style_id = ? AND material_id = ?").run(styleId, materialId),

    insert(img) {
      const seq = db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM style_images WHERE style_id = ?").get(img.styleId).n;
      db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, thumb, created_by, created_at, material_id)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(img.id, img.styleId, seq, img.width, img.height, img.data, img.thumb || null, img.createdBy || null, Date.now(), img.materialId || null);
    },

    /** 复制货号时图片一起复制（新 id） */
    /** materialIds：老物料 id → 新物料 id（复制货号时物料换了 id，物料图跟着换） */
    copyAll(fromStyleId, toStyleId, newId, materialIds = new Map()) {
      const ids = db.prepare("SELECT id, material_id FROM style_images WHERE style_id = ? ORDER BY seq").all(fromStyleId);
      const ins = db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, thumb, created_by, created_at, material_id)
                              SELECT ?, ?, seq, width, height, data, thumb, created_by, created_at, ? FROM style_images WHERE id = ?`);
      for (const { id, material_id: mid } of ids) {
        if (mid && !materialIds.has(mid)) continue;
        ins.run(newId(), toStyleId, mid ? materialIds.get(mid) : null, id);
      }
    },

    remove: (id) => db.prepare("DELETE FROM style_images WHERE id = ?").run(id),
  };
}

module.exports = { createImagesRepo };
