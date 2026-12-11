"use strict";
// 计算总入口：computeStyle(doc) 一次算出一个货号的数量、物料、决算。
// 浏览器里按 quantities → materials → costing → index 的顺序加载，都挂在 window.ERP_CALC。
(function () {
  const isNode = typeof require === "function" && typeof module !== "undefined";
  const Q = isNode ? require("./quantities") : globalThis.ERP_CALC;
  const M = isNode ? require("./materials") : globalThis.ERP_CALC;
  const C = isNode ? require("./costing") : globalThis.ERP_CALC;

  function computeStyle(doc) {
    const q = Q.computeQuantities(doc);
    const materials = M.computeMaterials(doc, q);
    const costing = C.computeCosting(doc, q, materials);
    return { ...q, materials, costing };
  }

  const api = {
    computeStyle,
    KINDS: M.KINDS,
    BASIS: M.BASIS,
    MAX_COLORS: Q.MAX_COLORS,
    kindLabel: M.kindLabel,
    defaultLossRate: M.defaultLossRate,
    defaultConfirmUse: M.defaultConfirmUse,
    orderUseOf: M.orderUseOf,
    batchesOf: M.batchesOf,
    defaultRoundQty: M.defaultRoundQty,
    roundsToInt: M.roundsToInt,
  };
  if (isNode) module.exports = api;
  else Object.assign(globalThis.ERP_CALC, api);
})();
