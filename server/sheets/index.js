"use strict";
// 一个货号的三张表（面料表、订单表、唛头表）。
const { buildFabricSheet } = require("./fabric-sheet");
const { buildOrderSheet } = require("./order-sheet");
const { buildMarkSheet } = require("./mark-sheet");
const { buildMasterSheet } = require("./master-sheet");
const { CELL_STYLES } = require("./cell-styles");

/** ctx = { contract, doc, computed } → [面料表, 订单表, 唛头表] 的 Grid */
const buildStyleSheets = (ctx) => [buildFabricSheet(ctx), buildOrderSheet(ctx), buildMarkSheet(ctx)];

module.exports = { buildStyleSheets, buildMasterSheet, CELL_STYLES };
