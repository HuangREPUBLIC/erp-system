"use strict";
// 导入老 Excel：上传预览 → 确认导入。
const fs = require("fs");
const express = require("express");
const multer = require("multer");
const asyncHandler = require("../middleware/async-handler");
const { badRequest } = require("../errors");

// 存成临时文件，只解压要读的几张表：有的表带一堆图片有两三百 MB，整个放内存服务器吃不消
const upload = multer({
  storage: multer.diskStorage({}),
  limits: { fileSize: 400 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    const ok = /\.xlsx$/i.test(file.originalname || "");
    cb(ok ? null : badRequest("只能导入 .xlsx 格式的 Excel（老的 .xls 请先另存为 .xlsx）"), ok);
  },
});

function createImportRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;

  const rm = (file) => () => fs.rm(file.path, { force: true }, () => {});

  // 后台导入：传完文件马上返回 job，前端轮询进度，能取消；同一个人重新上传会停掉上一次
  r.post("/import/jobs", auth, upload.single("file"), (req, res) => {
    if (!req.file) throw badRequest("请选择要导入的 Excel 文件");
    const j = services.importer.start(req.file.path, req.user, rm(req.file));
    res.json(services.importer.job(j.id, req.user));
  });
  r.get("/import/jobs/:id", auth, (req, res) => res.json(services.importer.job(req.params.id, req.user)));
  r.delete("/import/jobs/:id", auth, (req, res) => res.json(services.importer.cancel(req.params.id, req.user)));

  // 等结果的老接口：浏览器断开就停
  r.post("/import/preview", auth, upload.single("file"), asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest("请选择要导入的 Excel 文件");
    const j = services.importer.start(req.file.path, req.user, rm(req.file));
    res.once("close", () => { if (!res.writableFinished) j.ctrl.abort(); });
    res.json(await j.promise);
  }));

  r.post("/import/commit", auth, (req, res) => {
    res.json(services.importer.commit(req.body.token, req.body, req.user));
  });

  return r;
}

module.exports = { createImportRoutes };
