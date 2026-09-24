"use strict";
// 站内通知与系统推送订阅的读写。

const toNotice = (r) => ({ id: r.id, styleId: r.style_id, text: r.text, createdAt: r.created_at, readAt: r.read_at });

const DAY = 24 * 3600 * 1000;

function createNotificationsRepo(db) {
  return {
    insert(n) {
      db.prepare("INSERT INTO notifications (id, user_id, style_id, text, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(n.id, n.userId, n.styleId || null, n.text, Date.now());
    },
    listByUser: (userId) =>
      db.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50").all(userId).map(toNotice),
    unreadCount: (userId) =>
      db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(userId).n,

    /** ids 为空就全部标已读 */
    markRead(userId, ids) {
      const now = Date.now();
      if (!ids || !ids.length) {
        db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").run(now, userId);
        return;
      }
      const stmt = db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND id = ? AND read_at IS NULL");
      for (const id of ids) stmt.run(now, userId, String(id));
    },

    /** 已读的留 30 天，未读的最多留 90 天，免得越攒越多 */
    cleanup() {
      const now = Date.now();
      db.prepare("DELETE FROM notifications WHERE (read_at IS NOT NULL AND read_at < ?) OR created_at < ?")
        .run(now - 30 * DAY, now - 90 * DAY);
    },

    subscriptionsOf: (userId) =>
      db.prepare("SELECT * FROM push_subscriptions WHERE user_id = ?").all(userId)
        .map((r) => ({ endpoint: r.endpoint, keys: JSON.parse(r.keys) })),

    saveSubscription(userId, sub) {
      db.prepare(`INSERT INTO push_subscriptions (endpoint, user_id, keys, created_at) VALUES (?, ?, ?, ?)
                  ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys = excluded.keys`)
        .run(sub.endpoint, userId, JSON.stringify(sub.keys), Date.now());
    },

    removeSubscription: (endpoint) => db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint),
  };
}

module.exports = { createNotificationsRepo };
