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

  r.get("/outbound", (req, res) => res.json({ rows: services.stock.outbound() }));

  r.put("/outbound", (req, res) => res.json({ rows: services.stock.setOut(req.body, req.user) }));

  r.put("/outbound/date", (req, res) => res.json({ rows: services.stock.setOutDate(req.body, req.user) }));

  r.get("/outbound/ledger", asyncHandler(async (req, res) => {
    const id = typeof req.query.contractId === "string" ? req.query.contractId : "";
    sendXlsx(res, await services.export.outboundLedger(id));
  }));

  r.get("/outbound/export", asyncHandler(async (req, res) => {
    const q = req.query;
    const str = (v) => (typeof v === "string" ? v : "");
    sendXlsx(res, await services.export.outbound({ date: str(q.date), factory: str(q.factory), contractId: str(q.contractId) }, req.user));
  }));

  return r;
}

module.exports = { createStockRoutes };
