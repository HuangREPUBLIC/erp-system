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
    // 改数（修正后先改数、再点保存是两次）也查
    if (!b.clear && !rows.some((r) => r && (r.checked === true || r.qty !== undefined || r.sizes !== undefined))) return saveReceipt(id, body, user);
    const o = repos.purchaseOrders.byId(id);
    const k = o ? (b.batch === undefined || b.batch === null || b.batch === "" ? o.receipts.length - 1 : Number(b.batch)) : -1;
    const batch = o && o.receipts[k];
    if (b.clear && o) stock.assertNoOut(id, k); // 有出库先撤销出库
    // 点了「修正」的行库存先不算（带出的出库还留着），库存一时是负的：前后都把这批有数的行当保存过来比，修正后再存少了也拦得住
    let real = null;
    const view = batch && {
      on() {
        const cur = repos.purchaseOrders.byId(id);
        real = cur;
        repos.purchaseOrders.setReceipts(id, cur.receipts.map((x, j) => (j === k ? { ...x, rows: x.rows.map((r) => (r.qty ? { ...r, checked: true } : r)) } : x)), cur.receiptNo);
      },
      off() { repos.purchaseOrders.setReceipts(id, real.receipts, real.receiptNo); },
    };
    return stock.noNewNegatives(() => saveReceipt(id, body, user), { vanish: !b.clear, view });
  };
  stock.resync = (ids) => purchaseOrders.resyncOut(ids);
  const exporter = createExportService({ repos, styles, contracts, purchaseOrders, stock, settings });
  const importer = createImportService({ db, repos, styles, contracts, purchaseOrders });
  return { auth, users, styles, contracts, purchaseOrders, settings, stock, export: exporter, importer };
}

module.exports = { createServices };
