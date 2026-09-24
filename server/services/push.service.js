"use strict";
// 系统推送（Web Push）：VAPID 密钥第一次用时生成并存进 settings。
// 推送失败不影响业务；订阅失效（404/410）就删掉。测试环境不真发。
const webpush = require("web-push");

function createPushService({ repos, config }) {
  let keys = repos.settings.get("vapid");
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    repos.settings.set("vapid", keys);
  }
  webpush.setVapidDetails(config.vapidSubject, keys.publicKey, keys.privateKey);
  const enabled = config.env !== "test";

  return {
    publicKey: () => keys.publicKey,

    subscribe(userId, sub) {
      if (!sub || typeof sub.endpoint !== "string" || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return false;
      repos.notifications.saveSubscription(userId, { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
      return true;
    },

    unsubscribe: (endpoint) => repos.notifications.removeSubscription(String(endpoint || "")),

    /** 发给某人的所有设备；不等结果、不抛错 */
    sendToUser(userId, payload) {
      if (!enabled) return;
      for (const sub of repos.notifications.subscriptionsOf(userId)) {
        webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 86400, timeout: 10000 }).catch((e) => {
          if (e.statusCode === 404 || e.statusCode === 410) repos.notifications.removeSubscription(sub.endpoint);
          else console.warn("[push] 推送失败", e.statusCode || e.message);
        });
      }
    },
  };
}

module.exports = { createPushService };
