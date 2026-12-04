"use strict";
// 分数（包装管理）：所有订单共用一套，意大利胶袋正配AB 等。

const toPacking = (r) => r && ({ id: r.id, seq: r.seq, name: r.name, code: r.code, pack: r.pack, mode: r.mode });

function createPackingsRepo(db) {
  return {
    list: () => db.prepare("SELECT * FROM packings ORDER BY seq").all().map(toPacking),

    /** 合并前的老分数 id → 现在的 id（v4 合并包装管理时记下的） */
    aliases: () => new Map(db.prepare("SELECT old_id, new_id FROM packing_alias").all().map((r) => [r.old_id, r.new_id])),

    /** 包装管理页：每种分数用在几个货号上（删的时候提醒） */
    listWithUsage: () =>
      db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM style_packings sp WHERE sp.packing_id = p.id) AS style_count
                  FROM packings p ORDER BY p.seq`).all().map((r) => ({ ...toPacking(r), styleCount: r.style_count })),

    insert(p) {
      db.prepare("INSERT INTO packings (id, seq, name, code, pack, mode) VALUES (?, ?, ?, ?, ?, ?)")
        .run(p.id, p.seq, p.name, p.code, p.pack, p.mode);
    },

    update(p) {
      db.prepare("UPDATE packings SET seq = ?, name = ?, code = ?, pack = ?, mode = ? WHERE id = ?")
        .run(p.seq, p.name, p.code, p.pack, p.mode, p.id);
    },

    // 删掉分数会连带删掉各货号在这种分数下填的数量（外键级联）
    remove: (id) => db.prepare("DELETE FROM packings WHERE id = ?").run(id),
  };
}

module.exports = { createPackingsRepo };
