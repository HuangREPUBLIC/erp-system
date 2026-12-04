"use strict";
// 把各业务的路由挂到 /api 下，本文件不写业务逻辑。
const express = require("express");
const { createAuthRoutes } = require("./auth.routes");
const { createUsersRoutes } = require("./users.routes");
const { createContractsRoutes } = require("./contracts.routes");
const { createStylesRoutes } = require("./styles.routes");
const { createExportRoutes } = require("./export.routes");
const { createImportRoutes } = require("./import.routes");
const { createPurchaseOrdersRoutes } = require("./purchase-orders.routes");
const { createStockRoutes } = require("./stock.routes");

function createApiRouter(deps) {
  const api = express.Router();
  api.get("/health", (req, res) => res.json({ ok: true }));
  api.use("/", createAuthRoutes(deps));
  api.use("/users", createUsersRoutes(deps));
  api.use("/contracts", createContractsRoutes(deps));
  api.use("/", createStylesRoutes(deps));
  api.use("/", createExportRoutes(deps));
  api.use("/", createImportRoutes(deps));
  api.use("/", createPurchaseOrdersRoutes(deps));
  api.use("/stock", createStockRoutes(deps));
  return api;
}

module.exports = { createApiRouter };
