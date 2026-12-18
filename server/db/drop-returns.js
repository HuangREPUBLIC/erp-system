"use strict";
// 早先试用的「入库那边的退库」（purchase_orders.receipts 里 ret 的批）不要了，退库改到采购出库那边记。
// 删掉这些批；后面的批往前挪了，照它们带的出库（物料行批次里 po + rb）跟着改 rb，免得认错批。退库从来不带出库，没别的要删。

/** 纯数据处理：db 是打开的库（迁移里调用），返回删了几批 */
function dropTestReturns(db) {
  const moved = new Map(); // 采购合同 id → 老的第几批 → 新的第几批
  let n = 0;
  const setRc = db.prepare("UPDATE purchase_orders SET receipts = ? WHERE id = ?");
  for (const r of db.prepare("SELECT id, receipts FROM purchase_orders").all()) {
    const list = JSON.parse(r.receipts || "[]");
    if (!list.some((b) => b && b.ret)) continue;
    const map = new Map();
    const keep = [];
    list.forEach((b, k) => { if (b && b.ret) n++; else { map.set(k, keep.length); keep.push(b); } });
    setRc.run(JSON.stringify(keep), r.id);
    moved.set(r.id, map);
  }
  // 以前入库行存下的服装工厂是当时货号工厂的副本：清掉照货号走，老出库单的工厂、单号不变
  for (const r of db.prepare("SELECT id, receipts FROM purchase_orders WHERE receipts LIKE '%\"factory\"%'").all()) {
    const list = JSON.parse(r.receipts || "[]");
    for (const b of list) for (const x of (b && b.rows) || []) delete x.factory;
    setRc.run(JSON.stringify(list), r.id);
  }
  if (!moved.size) return n;
  const bump = db.prepare("UPDATE styles SET version = version + 1 WHERE id = (SELECT style_id FROM materials WHERE id = ?)");
  const setB = db.prepare("UPDATE material_lines SET batches = ? WHERE rowid = ?");
  for (const l of db.prepare("SELECT rowid AS id, material_id AS mid, batches FROM material_lines WHERE batches <> '[]'").all()) {
    const bs = JSON.parse(l.batches || "[]");
    let changed = false;
    const next = bs.map((b) => {
      const map = b && b.po && moved.get(b.po);
      const k = map && map.get(b.rb || 0);
      if (!map || k === undefined || k === (b.rb || 0)) return b;
      changed = true;
      const { rb: _rb, ...rest } = b;
      return k ? { ...rest, rb: k } : rest;
    });
    if (changed) { setB.run(JSON.stringify(next), l.id); bump.run(l.mid); } // 开着的老页面保存时提示刷新，不会把老 rb 写回去
  }
  return n;
}

module.exports = { dropTestReturns };
