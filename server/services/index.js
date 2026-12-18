"use strict";
// 把所有 service 建好放一起，路由通过它调用业务。
const { createAuthService } = require("./auth.service");
const { createUsersService } = require("./users.service");
const { createContractsService } = require("./contracts.service");
const { createStylesService } = require("./styles.service");
const { createExportService } = require("./export.service");
const { createImportService } = require("../importers/import.service");
const { createPurchaseOrdersService } = require("./purchase-orders.service");
const { createSettingsService } = require("./settings.service");
const { createStockService } = require("./stock.service");

function createServices({ db, repos, config }) {
  const auth = createAuthService({ repos, config });
  const users = createUsersService({ repos, auth });
  const styles = createStylesService({ db, repos });
  const contracts = createContractsService({ db, repos, styles });
  const purchaseOrders = createPurchaseOrdersService({ db, repos, styles });
  const settings = createSettingsService({ db, repos });
  const stock = createStockService({ db, repos, styles });
  // 入库改少了不能少过已出库的（库存不能变负）：存入库时让库存那边一起算
  const saveReceipt = purchaseOrders.saveReceipt;
  // 只有点「保存」（checked: true）和撤销入库才查：点「修改」把行打开、改日期、改附加费用都不会让库存变少到不对
  purchaseOrders.saveReceipt = (id, body, user) => {
    const b = body || {};
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!b.clear && !rows.some((r) => r && r.checked === true)) return saveReceipt(id, body, user);
    // 退库那批：每码、用过库存的料都单独看，退的不能超过库存
    const o = repos.purchaseOrders.byId(id);
    const batch = o && o.receipts[b.batch ?? o.receipts.length - 1];
    return stock.noNewNegatives(() => saveReceipt(id, body, user), { vanish: !b.clear, each: !!(batch && batch.ret) });
  };
  const exporter = createExportService({ repos, styles, contracts, purchaseOrders, stock });
  const importer = createImportService({ db, repos, styles, contracts, purchaseOrders });
  return { auth, users, styles, contracts, purchaseOrders, settings, stock, export: exporter, importer };
}

module.exports = { createServices };
