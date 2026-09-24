"use strict";
// 站内通知：写进通知表，同时发系统推送（点推送打开对应货号）。
const { uid } = require("../utils/ids");

function createNotifyService({ repos, push }) {
  return {
    /** 发给若干人；excludeId 是操作人自己，不用通知自己 */
    send(userIds, { styleId, text }, excludeId) {
      const targets = [...new Set(userIds)].filter((id) => id && id !== excludeId);
      for (const userId of targets) {
        repos.notifications.insert({ id: uid(), userId, styleId, text });
        push.sendToUser(userId, { title: "ERP", body: text, url: styleId ? `/style/${styleId}` : "/" });
      }
    },

    list(userId) {
      repos.notifications.cleanup();
      return { list: repos.notifications.listByUser(userId), unread: repos.notifications.unreadCount(userId) };
    },

    markRead: (userId, ids) => repos.notifications.markRead(userId, Array.isArray(ids) ? ids : null),
  };
}

module.exports = { createNotifyService };
