"use strict";
// 操作记录：谁、什么时候、对哪个合同/货号做了什么。姓名存快照，人删了记录照样看得懂。

const toLog = (r) => ({
  id: r.id, contractId: r.contract_id, styleId: r.style_id, userId: r.user_id, userName: r.user_name,
  action: r.action, detail: r.detail, createdAt: r.created_at,
});

function createOplogRepo(db) {
  return {
    add({ contractId = null, styleId = null, user, action, detail = "" }) {
      db.prepare(`INSERT INTO oplog (contract_id, style_id, user_id, user_name, action, detail, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(contractId, styleId, user ? user.id : null, user ? user.name : "", action, detail, Date.now());
    },
    /**
     * 自动保存时同一个人连续保存只留一条：最近一条是这个人 withinMs 内的同一动作，就只刷新时间。
     * 返回 true 表示已合并，不用再插新记录。
     */
    touchRecent({ styleId, user, action }, withinMs) {
      const last = db.prepare("SELECT * FROM oplog WHERE style_id = ? ORDER BY id DESC LIMIT 1").get(styleId);
      if (!last || last.user_id !== user.id || last.action !== action || Date.now() - last.created_at > withinMs) return false;
      db.prepare("UPDATE oplog SET created_at = ? WHERE id = ?").run(Date.now(), last.id);
      return true;
    },

    listByStyle: (styleId) =>
      db.prepare("SELECT * FROM oplog WHERE style_id = ? ORDER BY id DESC LIMIT 200").all(styleId).map(toLog),
  };
}

module.exports = { createOplogRepo };
