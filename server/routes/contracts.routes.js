"use strict";
// 合同与分数方案（登录即可用；删除的权限细节在 service 里）。
const express = require("express");

function createContractsRoutes({ services, mw }) {
  const r = express.Router();
  r.use(mw.authRequired);

  r.get("/", (req, res) => res.json({ contracts: services.contracts.list(req.query.q) }));

  r.post("/", (req, res) => res.json({ contract: services.contracts.create(req.body, req.user) }));

  r.get("/:id", (req, res) => res.json(services.contracts.detail(req.params.id)));

  r.patch("/:id", (req, res) => res.json({ contract: services.contracts.update(req.params.id, req.body, req.user) }));

  r.delete("/:id", (req, res) => {
    services.contracts.remove(req.params.id, req.user);
    res.json({ ok: true });
  });

  r.put("/:id/packings", (req, res) => {
    res.json({ packings: services.contracts.setPackings(req.params.id, req.body.packings, req.user) });
  });

  return r;
}

module.exports = { createContractsRoutes };
