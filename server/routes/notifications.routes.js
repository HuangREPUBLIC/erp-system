"use strict";
// 站内通知（铃铛）与系统推送订阅。
const express = require("express");

function createNotificationsRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;

  r.get("/notifications", auth, (req, res) => res.json(services.notify.list(req.user.id)));

  r.post("/notifications/read", auth, (req, res) => {
    services.notify.markRead(req.user.id, req.body.ids);
    res.json({ ok: true });
  });

  r.get("/push/key", auth, (req, res) => res.json({ publicKey: services.push.publicKey() }));

  r.post("/push/subscribe", auth, (req, res) => res.json({ ok: services.push.subscribe(req.user.id, req.body.subscription) }));

  r.post("/push/unsubscribe", auth, (req, res) => {
    services.push.unsubscribe(req.body.endpoint);
    res.json({ ok: true });
  });

  return r;
}

module.exports = { createNotificationsRoutes };
