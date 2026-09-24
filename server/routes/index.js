"use strict";
// 把各业务的路由挂到 /api 下，本文件不写业务逻辑。
const express = require("express");
const { createAuthRoutes } = require("./auth.routes");
const { createUsersRoutes } = require("./users.routes");
const { createContractsRoutes } = require("./contracts.routes");
const { createStylesRoutes } = require("./styles.routes");
const { createReviewRoutes } = require("./review.routes");
const { createNotificationsRoutes } = require("./notifications.routes");
const { createExportRoutes } = require("./export.routes");
const { createImportRoutes } = require("./import.routes");

function createApiRouter(deps) {
  const api = express.Router();
  api.get("/health", (req, res) => res.json({ ok: true }));
  api.use("/", createAuthRoutes(deps));
  api.use("/users", createUsersRoutes(deps));
  api.use("/contracts", createContractsRoutes(deps));
  api.use("/", createStylesRoutes(deps));
  api.use("/", createReviewRoutes(deps));
  api.use("/", createNotificationsRoutes(deps));
  api.use("/", createExportRoutes(deps));
  api.use("/", createImportRoutes(deps));
  return api;
}

module.exports = { createApiRouter };
