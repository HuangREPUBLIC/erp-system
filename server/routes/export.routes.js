"use strict";
// 导出 Excel：单个货号三张表、整个合同。
const express = require("express");
const asyncHandler = require("../middleware/async-handler");

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function sendXlsx(res, { filename, buffer, skipped }) {
  res.set("Content-Type", XLSX_TYPE);
  // 中文文件名用 RFC 5987 写法，浏览器才不会乱码
  res.set("Content-Disposition", `attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  if (skipped !== undefined) {
    res.set("X-Skipped", String(skipped));
    res.set("Access-Control-Expose-Headers", "X-Skipped, Content-Disposition");
  }
  res.send(buffer);
}

function createExportRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;

  r.get("/styles/:id/export", auth, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.style(req.params.id, req.user));
  }));

  r.get("/contracts/:id/export", auth, asyncHandler(async (req, res) => {
    sendXlsx(res, await services.export.contract(req.params.id, req.user));
  }));

  return r;
}

module.exports = { createExportRoutes };
