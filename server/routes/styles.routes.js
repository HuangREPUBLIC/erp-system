"use strict";
// 货号：新建（挂在订单下）、读、整份保存、复制、删除、操作记录、款式图。
// 本路由挂在 /api 根上，登录校验逐个接口加，免得把不存在的接口也拦成 401。
const express = require("express");
const multer = require("multer");
const { badRequest, notFound } = require("../errors");

// 前端先压成 JPEG 再传；这里只挡明显不对的
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 2 } });

function createStylesRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;

  r.post("/contracts/:id/styles", auth, (req, res) => {
    res.json({ style: services.styles.create(req.params.id, req.body, req.user) });
  });

  r.get("/recent", auth, (req, res) => res.json({ styles: services.styles.recent() }));

  r.get("/styles/:id", auth, (req, res) => res.json(services.styles.get(req.params.id)));

  r.put("/styles/:id", auth, (req, res) => res.json(services.styles.save(req.params.id, req.body, req.user)));
  // 采购合同里已经没有的入库行清掉：只在点了保存、删物料 / 颜色之后由页面叫（自动保存不清，改到一半的名称、颜色不会把入库删了）；
  // 清过了出库重算会让货号版本号 +1，页面重新拉一遍
  r.post("/styles/:id/prune", auth, (req, res) => {
    const { style } = services.styles.get(req.params.id);
    const n = services.purchaseOrders.pruneOrphans(style.contractId);
    res.json({ n, reload: services.styles.get(req.params.id).style.version !== style.version });
  });

  r.post("/contracts/:id/materials", auth, (req, res) => res.json(services.styles.addMaterial(req.params.id, req.body || {}, req.user)));
  r.post("/styles/:id/materials/sync", auth, (req, res) => res.json(services.styles.syncMaterial(req.params.id, req.body || {}, req.user)));
  r.post("/styles/:id/copy", auth, (req, res) => res.json({ style: services.styles.copy(req.params.id, req.user) }));

  r.delete("/styles/:id", auth, (req, res) => {
    const { style } = services.styles.get(req.params.id);
    services.styles.remove(req.params.id, req.user);
    services.purchaseOrders.pruneOrphans(style.contractId); // 采购合同里已经没有的入库行一起清
    res.json({ ok: true });
  });

  r.get("/styles/:id/log", auth, (req, res) => res.json({ log: services.styles.log(req.params.id) }));

  r.get("/styles/:id/sheets", auth, (req, res) => res.json(services.styles.sheets(req.params.id)));

  r.post("/styles/:id/images", auth, upload.fields([{ name: "file", maxCount: 1 }, { name: "thumb", maxCount: 1 }]), (req, res) => {
    const [file] = (req.files && req.files.file) || [];
    const [thumb] = (req.files && req.files.thumb) || [];
    if (!file) throw badRequest("没收到图片");
    res.json({ image: services.styles.addImage(req.params.id, file.buffer, req.body, req.user, thumb && thumb.buffer) });
  });

  r.post("/styles/:id/materials/:mid/image", auth, upload.fields([{ name: "file", maxCount: 1 }, { name: "thumb", maxCount: 1 }]), (req, res) => {
    const [file] = (req.files && req.files.file) || [];
    const [thumb] = (req.files && req.files.thumb) || [];
    if (!file) throw badRequest("没收到图片");
    res.json({ image: services.styles.setMaterialImage(req.params.id, req.params.mid, file.buffer, req.body, req.user, thumb && thumb.buffer) });
  });

  r.delete("/styles/:id/materials/:mid/image", auth, (req, res) => {
    services.styles.removeMaterialImage(req.params.id, req.params.mid, req.user);
    res.json({ ok: true });
  });

  r.delete("/styles/:id/images/:imageId", auth, (req, res) => {
    services.styles.removeImage(req.params.id, req.params.imageId, req.user);
    res.json({ ok: true });
  });

  // 不要登录：<img> 带不了登录头。图片 id 是随机的，猜不到；内容不会变，浏览器可以一直缓存
  const sendJpeg = (res, data) => {
    if (!data) throw notFound("找不到这张图片");
    res.set("Content-Type", "image/jpeg"); res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    res.send(data);
  };
  r.get("/images/:id", (req, res) => sendJpeg(res, services.styles.imageData(req.params.id)));
  r.get("/images/:id/thumb", (req, res) => sendJpeg(res, services.styles.imageThumb(req.params.id)));

  return r;
}

module.exports = { createStylesRoutes };
