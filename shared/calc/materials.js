"use strict";
// 物料计算：单耗 → 订料数/用料数 → 领料数（页面上叫出库数）→ 金额 → 余欠料，每个色组一行。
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

  /** 公司单耗 = 净单耗 × (1 + 损耗率)：面料是米/件，再乘门幅、克重折成公斤就是订料单耗；其余跟订料单耗一样 */
  const companyUseOf = (m) => num(m.netUse) * (1 + num(m.lossRate));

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

  /** 领料批次 [{ date, bolts, picked, extraFee }]；老数据（一行一个领料数、匹数、附加费用）当成一批 */
  function batchesOf(line) {
    if (Array.isArray(line.batches)) return line.batches;
    const has = [line.bolts, line.picked, line.extraFee].some((v) => v != null && v !== "");
    const v = (x) => (x == null || x === "" ? null : x);
    return has ? [{ date: "", bolts: v(line.bolts), picked: v(line.picked), extraFee: v(line.extraFee) }] : [];
  }

  function basisQty(m, line, q) {
    const key = m.basis === "color" ? q.basis.color[line.colorIdx] : q.basis[m.basis];
    return key || { order: 0, ship: 0 };
  }

  // 公斤、米这类按重量、长度计的单位，数量留两位小数；个、套、条这类取整（没见过的单位也取整）
  const DECIMAL_UNITS = new Set(["公斤", "千克", "kg", "kgs", "克", "g", "斤", "吨", "t", "磅", "lb", "lbs",
    "米", "m", "码", "yd", "yds", "厘米", "cm", "毫米", "mm", "升", "l", "毫升", "ml"]);
  /** 这个单位默认取整吗 */
  const defaultRoundQty = (unit) => !DECIMAL_UNITS.has(String(unit || "").trim().toLowerCase());
  /** 这条物料的数量取整吗：物料上的「四舍五入」开关（null = 没动过，按单位定） */
  const roundsToInt = (m) => (m.roundQty === null || m.roundQty === undefined ? defaultRoundQty(m.unit) : !!m.roundQty);
  /**
   * 物料数量：取整，或者留两位小数。先去掉浮点误差，免得 3.4999999… 被舍掉（两位小数时 14.495 → 14.5，不是 14.49）
   */
  const roundQty = (v, toInt) => (toInt ? Math.round(Math.round(v * 1e6) / 1e6) : Math.round(Math.round(v * 1e6) / 1e4) / 100);

  function computeLine(m, line, q, sizes) {
    const { order, ship } = basisQty(m, line, q);
    const toInt = roundsToInt(m);
    const orderUse = orderUseOf(m);
    const confirmUse = m.confirmUse != null && m.confirmUse !== "" ? num(m.confirmUse) : defaultConfirmUse(m, orderUse);
    const price = num(line.price);
    // 按尺码订货（主标、尺码标、拉链…）：每码 = 每码订单数 × 订料单耗。
    // 按色组的取这个色组的订单数，其余按全部 / 胶袋 / 纸盒订单把各色组加起来
    let bySize = null;
    if (m.bySize) {
      const src = m.basis === "bag" ? q.bag : m.basis === "box" ? q.box : q.cut;
      const rows = m.basis === "color" ? [src.qty[line.colorIdx] || {}] : Object.values(src.qty);
      bySize = {};
      for (const s of sizes) bySize[s] = roundQty(rows.reduce((t, r) => t + num(r[s]), 0) * orderUse, toInt);
    }
    // 按尺码订货的订料数 = 各码取整（或两位小数）后相加，跟采购订单里的各码行对得上；再去一次加法的浮点尾巴
    const orderMat = bySize ? roundQty(sizes.reduce((t, s) => t + bySize[s], 0), toInt) : roundQty(orderUse * order, toInt);
    const useMat = roundQty(confirmUse * ship, toInt);
    // 领料分批发：领料数、附加费用（少量领料的差价）、匹数按批相加；一批领料数都没填时按默认规则估
    const batches = batchesOf(line);
    const filled = (k) => batches.some((b) => b[k] != null && b[k] !== "");
    const sumOf = (k) => batches.reduce((t, b) => t + num(b[k]), 0);
    const pickedDefault = !filled("picked");
    const picked = pickedDefault ? defaultPicked(m.kind, orderMat, useMat) : sumOf("picked");
    const extraFee = sumOf("extraFee");
    const out = {
      colorIdx: line.colorIdx == null ? null : line.colorIdx,
      order, ship, companyUse: companyUseOf(m), orderUse, confirmUse,
      unitCost: confirmUse * price,
      orderMat, useMat, picked, pickedDefault,
      orderAmount: orderMat * price,
      extraFee,
      bolts: filled("bolts") ? sumOf("bolts") : null,
      batchAmounts: batches.map((b) => num(b.picked) * price + num(b.extraFee)),
      pickAmount: picked * price + extraFee,
      surplus: picked - useMat,
      bySize,
    };
    return out;
  }

  function computeMaterials(doc, q) {
    return (doc.materials || []).map((m) => ({
      lines: (m.lines || []).map((line) => computeLine(m, line, q, doc.sizes || [])),
    }));
  }

  const api = { computeMaterials, orderUseOf, defaultConfirmUse, defaultLossRate, kindLabel, batchesOf, defaultRoundQty, roundsToInt, KINDS, BASIS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign((globalThis.ERP_CALC = globalThis.ERP_CALC || {}), api);
})();
