"use strict";
// 组装整个服务：打开库 → 建 repositories → 建 services → 挂路由。测试和 index.js 都从这里拿 app。
const fs = require("fs");
const path = require("path");
const express = require("express");
const { openDb } = require("./db/connection");
const { migrate } = require("./db/schema");
const { seedUsers } = require("./db/seed");
const { createRepositories } = require("./repositories");
const { createServices } = require("./services");
const { createAuthMiddleware } = require("./middleware/auth");
const { createApiRouter } = require("./routes");
const { apiNotFound, errorHandler } = require("./middleware/error-handler");

// 前端每个请求都带 X-ERP-Client。部署后还开着的老页面不认识新的数据格式，存了会丢数据，所以只让看不让改，提示刷新。
// 接口格式有不兼容的改动时，这里和 public/js/api.js 的 CLIENT_FORMAT 一起 +1。
const CLIENT_FORMAT = 10;

const PUBLIC_DIR = path.resolve(__dirname, "..", "public");
const SHARED_DIR = path.resolve(__dirname, "..", "shared");

function createApp(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = openDb(path.join(config.dataDir, "erp.db"));
  migrate(db);

  const repos = createRepositories(db);
  const services = createServices({ db, repos, config });
  seedUsers({ repos, config, auth: services.auth });
  services.purchaseOrders.pruneAll(); // 老数据里采购合同已经没有的入库行，起服务时清一遍
  repos.images.pruneMaterialImages();
  const mw = createAuthMiddleware(services.auth);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  // 不让别的网站把 ERP 套在框里骗人点；浏览器照给的类型认文件；站外链接不带上页面地址
  app.use((req, res, next) => {
    res.set({ "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" });
    next();
  });
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || Number(req.get("x-erp-client")) >= CLIENT_FORMAT) return next();
    res.status(426).json({ error: "系统刚更新过，请刷新页面后再操作" });
  });
  app.use("/api", createApiRouter({ services, mw }), apiNotFound);

  // 前端静态文件；shared/ 里是前后端共用的计算代码
  app.use("/shared", express.static(SHARED_DIR));
  app.use(express.static(PUBLIC_DIR, { index: false }));
  // 电脑版安装包（desktop/ 打的 ERP-Setup.exe）放在 数据目录/download，不进 git
  app.use("/download", express.static(path.join(config.dataDir, "download"), { index: false }), (req, res) => res.status(404).send("没有这个文件"));
  // 单页应用：非 /api 的 GET 都回 index.html，由前端路由处理
  app.get("*", (req, res, next) => {
    const index = path.join(PUBLIC_DIR, "index.html");
    if (!fs.existsSync(index)) return next();
    res.set("Cache-Control", "no-cache");
    res.sendFile(index);
  });
  app.use(errorHandler);

  return {
    app,
    db,
    repos,
    services,
    close() { db.close(); },
  };
}

module.exports = { createApp, CLIENT_FORMAT };
