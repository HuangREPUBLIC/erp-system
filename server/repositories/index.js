"use strict";
// 把所有 repository 建好放一起，service 通过它拿数据。
const { createUsersRepo } = require("./users.repo");
const { createContractsRepo } = require("./contracts.repo");
const { createPackingsRepo } = require("./packings.repo");
const { createStylesRepo } = require("./styles.repo");
const { createMaterialsRepo } = require("./materials.repo");
const { createOplogRepo } = require("./oplog.repo");
const { createPurchaseOrdersRepo } = require("./purchase-orders.repo");
const { createSettingsRepo } = require("./settings.repo");
const { createImagesRepo } = require("./images.repo");
const { createStockRepo } = require("./stock.repo");

function createRepositories(db) {
  return {
    users: createUsersRepo(db),
    contracts: createContractsRepo(db),
    packings: createPackingsRepo(db),
    styles: createStylesRepo(db),
    materials: createMaterialsRepo(db),
    oplog: createOplogRepo(db),
    purchaseOrders: createPurchaseOrdersRepo(db),
    settings: createSettingsRepo(db),
    images: createImagesRepo(db),
    stock: createStockRepo(db),
  };
}

module.exports = { createRepositories };
