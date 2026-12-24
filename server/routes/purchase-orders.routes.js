"use strict";
// 采购订单（挂在订单下，含追加订单、采购入库）和设置（码型尺码、包装管理、录入下拉提示）。登录即可用，不分角色。
const express = require("express");
const asyncHandler = require("../middleware/async-handler");
const { sendXlsx } = require("./export.routes");

function createPurchaseOrdersRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;
  const po = services.purchaseOrders;

  r.get("/contracts/:id/purchase-orders", auth, (req, res) => res.json(po.list(req.params.id)));

  // 物料页生成采购合同：还没进采购合同的物料行、各类默认合同号
  r.get("/contracts/:id/open-lines", auth, (req, res) => res.json(po.openLines(req.params.id)));

  r.post("/contracts/:id/purchase-orders", auth, (req, res) => {
    res.json({ order: po.create(req.params.id, req.body, req.user) });
  });

  r.get("/purchase-orders/:id", auth, (req, res) => res.json(po.get(req.params.id)));

  // 追加（物料卡片上）：先看这条链上同名物料各行的需要、已采购、缺口，再填数新出一张（编号默认 ML001A）
  r.get("/purchase-orders/:id/append-preview", auth, (req, res) => res.json(po.appendPreview(req.params.id, String(req.query.key || ""))));
  r.post("/purchase-orders/:id/append", auth, (req, res) => res.json({ order: po.append(req.params.id, req.body, req.user) }));

  // 采购入库：全部采购订单的入库情况、一张的入库（分批：?batch=第几批，从 0 起，不给 = 最后一批；改实收数、校正、撤销、加一批）、入库单
  r.get("/receipts", auth, (req, res) => res.json({ orders: po.receipts(typeof req.query.contractId === "string" ? req.query.contractId : "") }));

  r.get("/receipts/export", auth, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.file("receiptLedger", req.query, req.user));
  }));

  r.get("/purchase-orders/:id/receipt", auth, (req, res) => res.json(po.receipt(req.params.id, req.query.batch)));

  r.put("/purchase-orders/:id/receipt", auth, (req, res) => res.json(po.saveReceipt(req.params.id, req.body, req.user)));

  r.post("/purchase-orders/:id/receipt/batches", auth, (req, res) => res.json(po.addBatch(req.params.id, req.user)));

  // 冲（退回供应商）：加一张、改（带 no）、撤销
  r.post("/purchase-orders/:id/receipt/backs", auth, (req, res) => res.json(po.saveBack(req.params.id, req.body, req.user)));
  r.put("/purchase-orders/:id/receipt/backs", auth, (req, res) => res.json(po.saveBack(req.params.id, req.body, req.user)));
  r.delete("/purchase-orders/:id/receipt/backs", auth, (req, res) => res.json(po.removeBack(req.params.id, req.body, req.user)));

  r.get("/purchase-orders/:id/receipt/export", auth, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.file("receipt", { id: req.params.id, batch: req.query.batch, back: req.query.back }, req.user));
  }));

  r.put("/purchase-orders/:id", auth, (req, res) => res.json(po.update(req.params.id, req.body, req.user)));

  r.delete("/purchase-orders/:id", auth, (req, res) => {
    po.remove(req.params.id, req.user);
    res.json({ ok: true });
  });

  r.get("/purchase-orders/:id/export", auth, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.file("purchaseOrder", { id: req.params.id }, req.user));
  }));

  r.get("/purchase-orders/:id/sheet", auth, (req, res) => res.json(services.export.sheets("purchaseOrder", { id: req.params.id }, req.user)));

  r.get("/lookups", auth, (req, res) => res.json(services.settings.lookups()));

  r.put("/lookups/hidden", auth, (req, res) => res.json(services.settings.setSuggestHidden(req.body, req.user)));

  // 基础信息：颜色（color 物料颜色 / colorName 色组颜色）、面料 fabric、辅料 trim、工厂 factory
  r.get("/masters/:type", auth, (req, res) => res.json({ rows: services.settings.masterRows(req.params.type) }));
  r.put("/masters/:type", auth, (req, res) => res.json({ rows: services.settings.saveMaster(req.params.type, req.body, req.user) }));
  r.delete("/masters/:type", auth, (req, res) => res.json({ rows: services.settings.removeMaster(req.params.type, req.body, req.user) }));

  // 颜色对照表：中文颜色 ↔ 意大利颜色
  r.get("/color-pairs", auth, (req, res) => res.json({ rows: services.settings.colorPairs() }));
  r.put("/color-pairs", auth, (req, res) => res.json({ rows: services.settings.saveColorPair(req.body, req.user) }));
  r.delete("/color-pairs", auth, (req, res) => res.json({ rows: services.settings.removeColorPair(req.body, req.user) }));

  r.get("/packings", auth, (req, res) => res.json({ packings: services.settings.packings() }));

  r.put("/packings", auth, (req, res) => {
    res.json({ packings: services.settings.setPackings(req.body.packings, req.user, req.body.from) });
  });

  r.put("/settings/size-groups", auth, (req, res) => {
    res.json({ sizeGroups: services.settings.setSizeGroups(req.body.sizeGroups, req.user) });
  });

  return r;
}

module.exports = { createPurchaseOrdersRoutes };
