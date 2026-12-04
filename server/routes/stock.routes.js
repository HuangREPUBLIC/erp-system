"use strict";
// 库存管理：余料 / 欠料按物料汇总、手动修正。登录即可用，不分角色。
const express = require("express");

function createStockRoutes({ services, mw }) {
  const r = express.Router();
  r.use(mw.authRequired);

  r.get("/", (req, res) => res.json({ items: services.stock.list() }));

  r.post("/fixes", (req, res) => res.json({ items: services.stock.fix(req.body, req.user) }));

  return r;
}

module.exports = { createStockRoutes };
