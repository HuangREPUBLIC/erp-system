"use strict";
// 导入老 Excel：上传预览 → 确认导入。
const express = require("express");
const multer = require("multer");
const asyncHandler = require("../middleware/async-handler");
const { badRequest } = require("../errors");
const { oneAtATime } = require("../middleware/one-at-a-time");

// 原 FW2728 文件 13MB（带图片），给到 60MB 足够
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 60 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    const ok = /\.xlsx$/i.test(file.originalname || "");
    cb(ok ? null : badRequest("只能导入 .xlsx 格式的 Excel（老的 .xls 请先另存为 .xlsx）"), ok);
  },
});

function createImportRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;

  r.post("/import/preview", auth, oneAtATime, upload.single("file"), asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest("请选择要导入的 Excel 文件");
    res.json(await services.importer.preview(req.file.buffer, req.user));
  }));

  r.post("/import/commit", auth, (req, res) => {
    res.json(services.importer.commit(req.body.token, req.body, req.user));
  });

  return r;
}

module.exports = { createImportRoutes };
