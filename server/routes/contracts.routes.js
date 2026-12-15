"use strict";
// 订单（登录即可用；删除的权限细节在 service 里）。表名、接口路径还叫 contracts，跟老数据一致。
const express = require("express");

function createContractsRoutes({ services, mw }) {
  const r = express.Router();
  r.use(mw.authRequired);

  r.get("/", (req, res) => res.json({ contracts: services.contracts.list(req.query.q) }));

  r.post("/", (req, res) => res.json({ contract: services.contracts.create(req.body, req.user) }));

  r.get("/:id", (req, res) => res.json(services.contracts.detail(req.params.id)));

  // 改抬头、手填上季件数 prevTotal：只改传了的字段；PATCH、PUT 一样
  const update = (req, res) => res.json({ contract: services.contracts.update(req.params.id, req.body, req.user) });
  r.patch("/:id", update);
  r.put("/:id", update);

  r.delete("/:id", (req, res) => {
    services.contracts.remove(req.params.id, req.user);
    res.json({ ok: true });
  });

  return r;
}

module.exports = { createContractsRoutes };
