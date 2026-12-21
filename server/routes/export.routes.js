"use strict";
// 导出 Excel：单个货号三张表、整个订单、导入模板（采购订单的导出在 purchase-orders.routes）。
const express = require("express");
const asyncHandler = require("../middleware/async-handler");
const { oneAtATime } = require("../middleware/one-at-a-time");

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function sendXlsx(res, { filename, buffer }) {
  res.set("Content-Type", XLSX_TYPE);
  // 中文文件名用 RFC 5987 写法，浏览器才不会乱码
  res.set("Content-Disposition", `attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(buffer);
}

function createExportRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;

  r.get("/styles/:id/export", auth, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.file("style", { id: req.params.id }, req.user));
  }));

  r.get("/contracts/:id/export", auth, oneAtATime, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.file("contract", { id: req.params.id, types: req.query.types, styles: req.query.styles, factory: req.query.factory, supplier: req.query.supplier }, req.user));
  }));

  // 导出前先看：/sheets/receipt?id=…&batch=…、/sheets/outbound?po=…&factory=…&rb=…、/sheets/receiptLedger?contractId=… 等，跟导出的是同一份表格
  r.get("/sheets/:kind", auth, (req, res) => res.json(services.export.sheets(req.params.kind, req.query, req.user)));

  r.get("/import/template", auth, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.importTemplate());
  }));

  return r;
}

module.exports = { createExportRoutes, sendXlsx };
