"use strict";
// 货号：新建（挂在合同下）、读、整份保存、复制、删除、操作记录。
// 本路由挂在 /api 根上，登录校验逐个接口加，免得把不存在的接口也拦成 401。
const express = require("express");

function createStylesRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;

  r.post("/contracts/:id/styles", auth, (req, res) => {
    res.json({ style: services.styles.create(req.params.id, req.body, req.user) });
  });

  r.get("/drafts", auth, (req, res) => res.json({ styles: services.styles.recentDrafts() }));

  r.get("/styles/:id", auth, (req, res) => res.json(services.styles.get(req.params.id)));

  r.put("/styles/:id", auth, (req, res) => res.json(services.styles.save(req.params.id, req.body, req.user)));

  r.post("/styles/:id/copy", auth, (req, res) => res.json({ style: services.styles.copy(req.params.id, req.user) }));

  r.delete("/styles/:id", auth, (req, res) => {
    services.styles.remove(req.params.id, req.user);
    res.json({ ok: true });
  });

  r.get("/styles/:id/log", auth, (req, res) => res.json({ log: services.styles.log(req.params.id) }));

  r.get("/styles/:id/sheets", auth, (req, res) => res.json(services.styles.sheets(req.params.id)));

  return r;
}

module.exports = { createStylesRoutes };
