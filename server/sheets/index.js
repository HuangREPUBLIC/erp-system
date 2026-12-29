"use strict";
// 一个货号的三张表（面料表、订单表、唛头表）。
const { buildFabricSheet } = require("./fabric-sheet");
const { buildOrderSheet } = require("./order-sheet");
const { buildMarkSheet } = require("./mark-sheet");
const { buildMasterSheet } = require("./master-sheet");
const { buildPoSheet, buildTrimPoSheet } = require("./po-sheet");
const { buildSlipSheet, buildLedgerSheet, buildPayableSheet, buildFlowSheet, partsSent } = require("./slip-sheet");
const { buildCostSheet } = require("./cost-sheet");
const { buildUsageSheets } = require("./usage-sheet");
const { buildBagBoxSheet } = require("./bag-box-sheet");
const { buildPackSheet } = require("./pack-sheet");
const { buildPackingSheets } = require("./packing-sheet");
const { buildSewingSheets } = require("./sewing-sheet");
const { buildPrintContract, buildPrintDetailSheet, buildScheduleSheet, buildFabricShipSheets } = require("./print-sheet");
const { CELL_STYLES } = require("./cell-styles");

/**
 * ctx = { contract, doc, computed } → [面料表, 订单表, 唛头表] 的 Grid。
 * 色组按实际个数排（不足 4 个不留空位）；opts.minColors = 4 时跟原表一样固定 4 个（逐格核对用）。
 */
const buildStyleSheets = (ctx, opts) => [buildFabricSheet(ctx, opts), buildOrderSheet(ctx, opts), buildMarkSheet(ctx, opts)];

/** 采购合同 + 后面附的各种「订货明细」（按分数订的料）；全是印绣花的（印绣厂的）出成印绣加工合同，全是车缝 / 包装辅料的出成辅料采购订单 */
const onlyKinds = (ctx, ks) => ctx.lines.length && ctx.lines.every((l) => ks.includes(l.kind));
const buildPoSheets = (ctx) => (onlyKinds(ctx, ["print"]) ? [buildPrintContract(ctx)]
  : [onlyKinds(ctx, ["sewing", "packing"]) ? buildTrimPoSheet(ctx) : buildPoSheet(ctx), ...(ctx.packs || []).map(buildPackSheet)]);

module.exports = { buildBagBoxSheet, buildPrintDetailSheet, buildScheduleSheet, buildFabricShipSheets, buildPackingSheets, buildSewingSheets, buildStyleSheets, buildCostSheet, buildUsageSheets, buildPoSheets, buildMasterSheet, buildPoSheet, buildSlipSheet, buildLedgerSheet, buildPayableSheet, buildFlowSheet, partsSent, CELL_STYLES };
