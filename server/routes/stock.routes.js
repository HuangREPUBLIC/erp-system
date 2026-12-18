"use strict";
// 库存管理（入库 − 出库 ± 盘点）、采购出库（各货号的出库批次合成出库单）。登录即可用，不分角色。
const express = require("express");
const asyncHandler = require("../middleware/async-handler");
const { sendXlsx } = require("./export.routes");

function createStockRoutes({ services, mw }) {
  const r = express.Router();
  r.use(mw.authRequired);

  r.get("/", (req, res) => res.json({ items: services.stock.list() }));

  r.get("/available", (req, res) => res.json(services.stock.available()));

  r.post("/fixes", (req, res) => res.json({ items: services.stock.fix(req.body, req.user) }));

  r.get("/outbound", (req, res) => {
    const cid = typeof req.query.contractId === "string" ? req.query.contractId : "";
    res.json({ slips: services.stock.slips(cid) });
  });

  r.put("/outbound", (req, res) => res.json({ slips: services.stock.setOut(req.body, req.user) }));

  r.put("/outbound/date", (req, res) => res.json({ slips: services.stock.setOutDate(req.body, req.user) }));
  r.put("/outbound/factory", (req, res) => res.json({ slips: services.stock.setOutFactory(req.body, req.user) }));
  r.post("/outbound/batches", (req, res) => res.json({ slips: services.stock.addOut(req.body, req.user) }));
  r.delete("/outbound/batches", (req, res) => res.json({ slips: services.stock.removeOut(req.body, req.user) }));
  // 退库（服装工厂退回仓库）：加一张、改（带 no）、删
  r.post("/outbound/returns", (req, res) => res.json({ slips: services.stock.saveReturn(req.body, req.user) }));
  r.put("/outbound/returns", (req, res) => res.json({ slips: services.stock.saveReturn(req.body, req.user) }));
  r.delete("/outbound/returns", (req, res) => res.json({ slips: services.stock.removeReturn(req.body, req.user) }));

  r.get("/outbound/ledger", asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.file("outboundLedger", req.query, req.user));
  }));

  r.get("/outbound/export", asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.file("outbound", req.query, req.user));
  }));

  return r;
}

module.exports = { createStockRoutes };
