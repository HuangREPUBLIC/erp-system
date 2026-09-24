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

const PUBLIC_DIR = path.resolve(__dirname, "..", "public");
const SHARED_DIR = path.resolve(__dirname, "..", "shared");

function createApp(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = openDb(path.join(config.dataDir, "erp.db"));
  migrate(db);

  const repos = createRepositories(db);
  const services = createServices({ db, repos, config });
  seedUsers({ repos, config, auth: services.auth });
  const mw = createAuthMiddleware(services.auth);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", createApiRouter({ services, repos, mw, config }), apiNotFound);

  // 前端静态文件；shared/ 里是前后端共用的计算代码
  app.use("/shared", express.static(SHARED_DIR));
  app.use(express.static(PUBLIC_DIR, { index: false }));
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

module.exports = { createApp };
