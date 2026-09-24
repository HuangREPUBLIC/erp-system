"use strict";
// 物料计算：单耗 → 订料数/用料数 → 领料数 → 金额 → 余欠料，每个色组一行。
// 对应 Excel 总表左半边 W..AI 列。
(function () {
  const { num } = typeof require === "function" ? require("./quantities") : globalThis.ERP_CALC;

  const KINDS = { fabric: "面料", sewing: "车缝辅料", packing: "包装辅料", print: "印绣花", labor: "工费" };
  const BASIS = { color: "按色组", all: "全部订单", bag: "胶袋订单", box: "纸盒订单" };
  // 新建物料时默认的订料损耗率（Excel 里面料 ×1.03、主标类辅料 ×1.1）
  const DEFAULT_LOSS = { fabric: 0.03, sewing: 0.1, packing: 0, print: 0, labor: 0 };

  const defaultLossRate = (kind) => DEFAULT_LOSS[kind] || 0;
  /** 类别名：工费按胶袋/纸盒分成两种（跟原表一样） */
  const kindLabel = (m) => (m.kind === "labor" ? (m.basis === "box" ? "纸盒工费" : "胶袋工费") : KINDS[m.kind]);

  /** 订料单耗：面料按米数×门幅×克重折成公斤，其余按件；都乘 (1 + 损耗率) */
  function orderUseOf(m) {
    const loss = 1 + num(m.lossRate);
    if (m.kind === "fabric") return num(m.netUse) * num(m.width) * num(m.gsm) / 1000 * loss;
    return num(m.netUse) * loss;
  }

  /** 确认单耗没填时的默认值：面料 = 订料单耗；车缝辅料 = 净单耗 × 1.1（Excel 惯例）；其余 = 净单耗 */
  function defaultConfirmUse(m, orderUse) {
    if (m.kind === "fabric") return orderUse;
    if (m.kind === "sewing") return num(m.netUse) * 1.1;
    return num(m.netUse);
  }

  /** 领料数没填时的默认值：面料、车缝辅料按订料数；包装、印花按用料数；工费没有领料 */
  function defaultPicked(kind, orderMat, useMat) {
    if (kind === "labor") return 0;
    if (kind === "packing" || kind === "print") return useMat;
    return orderMat;
  }

  function basisQty(m, line, q) {
    const key = m.basis === "color" ? q.basis.color[line.colorIdx] : q.basis[m.basis];
    return key || { order: 0, ship: 0 };
  }

  function computeLine(m, line, q, sizes) {
    const { order, ship } = basisQty(m, line, q);
    const orderUse = orderUseOf(m);
    const confirmUse = m.confirmUse != null && m.confirmUse !== "" ? num(m.confirmUse) : defaultConfirmUse(m, orderUse);
    const price = num(line.price);
    const orderMat = orderUse * order;
    const useMat = confirmUse * ship;
    const pickedDefault = line.picked == null || line.picked === "";
    const picked = pickedDefault ? defaultPicked(m.kind, orderMat, useMat) : num(line.picked);
    const extraFee = num(line.extraFee);
    const out = {
      colorIdx: line.colorIdx == null ? null : line.colorIdx,
      order, ship, orderUse, confirmUse,
      unitCost: confirmUse * price,
      orderMat, useMat, picked, pickedDefault,
      orderAmount: orderMat * price,
      extraFee,
      pickAmount: picked * price + extraFee,
      surplus: picked - useMat,
      bySize: null,
    };
    // 主标、尺码标这类要按尺码分别订货
    if (m.bySize && m.basis === "color") {
      const cutRow = q.cut.qty[line.colorIdx] || {};
      out.bySize = {};
      for (const s of sizes) out.bySize[s] = num(cutRow[s]) * orderUse;
    }
    return out;
  }

  function computeMaterials(doc, q) {
    return (doc.materials || []).map((m) => ({
      lines: (m.lines || []).map((line) => computeLine(m, line, q, doc.sizes || [])),
    }));
  }

  const api = { computeMaterials, orderUseOf, defaultConfirmUse, defaultLossRate, kindLabel, KINDS, BASIS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign((globalThis.ERP_CALC = globalThis.ERP_CALC || {}), api);
})();
