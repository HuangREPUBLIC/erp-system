"use strict";
// 合同的分数方案（意大利胶袋正配AB 等）读写。

const toPacking = (r) => r && ({ id: r.id, contractId: r.contract_id, seq: r.seq, name: r.name, code: r.code, pack: r.pack, mode: r.mode });

function createPackingsRepo(db) {
  return {
    listByContract: (contractId) =>
      db.prepare("SELECT * FROM packings WHERE contract_id = ? ORDER BY seq").all(contractId).map(toPacking),

    insert(p) {
      db.prepare("INSERT INTO packings (id, contract_id, seq, name, code, pack, mode) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(p.id, p.contractId, p.seq, p.name, p.code, p.pack, p.mode);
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
