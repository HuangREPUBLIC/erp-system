"use strict";
// 键值设置（VAPID 密钥等），值存 JSON 字符串。

function createSettingsRepo(db) {
  return {
    get(key) {
      const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
      return r ? JSON.parse(r.value) : null;
    },
    set(key, value) {
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(key, JSON.stringify(value));
    },
  };
}

module.exports = { createSettingsRepo };
