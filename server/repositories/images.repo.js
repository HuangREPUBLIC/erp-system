"use strict";
// 款式图、物料图（material_id 有值）：图片字节存在 style_images.data（BLOB），列表只读宽高，不读图。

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

    /** 这张图是哪个货号的、哪条物料的（款式图 materialId 是 null） */
    owner: (id) => db.prepare("SELECT style_id AS styleId, material_id AS materialId FROM style_images WHERE id = ?").get(id) || null,

    /** 有几张款式图；给了 materialId 就是那条物料有几张图 */
    count: (styleId, materialId = null) => db.prepare("SELECT COUNT(*) AS n FROM style_images WHERE style_id = ? AND material_id IS ?").get(styleId, materialId).n,

    /** 这个货号各条物料的图，按加的先后：物料 id → [{ id, width, height }] */
    materialImages(styleId) {
      const by = new Map();
      for (const r of db.prepare("SELECT material_id, id, width, height FROM style_images WHERE style_id = ? AND material_id IS NOT NULL ORDER BY seq, created_at").all(styleId)) {
        if (!by.has(r.material_id)) by.set(r.material_id, []);
        by.get(r.material_id).push({ id: r.id, width: r.width, height: r.height });
      }
      return Object.fromEntries(by);
    },

    /** 物料已经删掉的图。保存时不删：点了撤回、冲突后用自己的，物料回来图也要在；起服务时才清 */
    pruneMaterialImages: () => db.prepare("DELETE FROM style_images WHERE material_id IS NOT NULL AND material_id NOT IN (SELECT id FROM materials)").run(),

    insert(img) {
      const seq = db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM style_images WHERE style_id = ?").get(img.styleId).n;
      db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, thumb, created_by, created_at, material_id)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(img.id, img.styleId, seq, img.width, img.height, img.data, img.thumb || null, img.createdBy || null, Date.now(), img.materialId || null);
    },

    /** 一张图复制给另一个货号的一条物料（新 id） */
    copyOne: (imageId, id, styleId, materialId) =>
      db.prepare(`INSERT INTO style_images (id, style_id, seq, width, height, data, thumb, created_by, created_at, material_id)
                  SELECT ?, ?, seq, width, height, data, thumb, created_by, created_at, ? FROM style_images WHERE id = ?`).run(id, styleId, materialId, imageId),

    /** 复制货号时图片一起复制（新 id） */
    /** materialIds：老物料 id → 新物料 id（复制货号时物料换了 id，物料图跟着换） */
    copyAll(fromStyleId, toStyleId, newId, materialIds = new Map()) {
      const ids = db.prepare("SELECT id, material_id FROM style_images WHERE style_id = ? ORDER BY seq").all(fromStyleId);
      for (const { id, material_id: mid } of ids) {
        if (mid && !materialIds.has(mid)) continue;
        this.copyOne(id, newId(), toStyleId, mid ? materialIds.get(mid) : null);
      }
    },

    remove: (id) => db.prepare("DELETE FROM style_images WHERE id = ?").run(id),
  };
}

module.exports = { createImagesRepo };
