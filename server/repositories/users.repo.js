"use strict";
// 账号表读写。只管 SQL，权限和校验在 users.service。

function toUser(r) {
  if (!r) return null;
  return {
    id: r.id, name: r.name, phone: r.phone, passwordHash: r.password_hash, role: r.role,
    active: !!r.active, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function createUsersRepo(db) {
  return {
    byId: (id) => toUser(db.prepare("SELECT * FROM users WHERE id = ?").get(id)),
    byPhone: (phone) => toUser(db.prepare("SELECT * FROM users WHERE phone = ?").get(phone)),
    // 在职的在前，同组按创建时间
    list: () => db.prepare("SELECT * FROM users ORDER BY active DESC, created_at ASC").all().map(toUser),
    listActiveAdmins: () => db.prepare("SELECT * FROM users WHERE role = 'admin' AND active = 1").all().map(toUser),
    count: () => db.prepare("SELECT COUNT(*) AS n FROM users").get().n,

    insert(u) {
      const now = Date.now();
      db.prepare(`INSERT INTO users (id, name, phone, password_hash, role, active, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, 1, ?, ?)`)
        .run(u.id, u.name, u.phone, u.passwordHash, u.role, now, now);
    },

    update(id, { name, phone, role, active }) {
      db.prepare("UPDATE users SET name = ?, phone = ?, role = ?, active = ?, updated_at = ? WHERE id = ?")
        .run(name, phone, role, active ? 1 : 0, Date.now(), id);
    },

    setPassword(id, passwordHash) {
      db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(passwordHash, Date.now(), id);
    },
  };
}

module.exports = { createUsersRepo };
