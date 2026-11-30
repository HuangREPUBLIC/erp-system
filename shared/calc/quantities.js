"use strict";
// 数量计算：配比 → 每箱件数 → 各分数箱数与每色每码件数 → 胶袋/纸盒/裁剪总数 → 订单数与出运数。
// 公式照 Excel「物料明细总表」右半边（AM..BR）和 Z/AA 列，乘除顺序一致，结果才能逐格对上。
(function () {
  const MAX_COLORS = 12; // 原表只有 VAR.1–4；超过 4 个色组时三张表和总表往下加行
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : Number(v) || 0);
  const sumSizes = (row, sizes) => sizes.reduce((t, s) => t + num(row && row[s]), 0);

  /** 按色组、按尺码把若干分数的数量加起来 */
  function addUp(list, colors, sizes) {
    const qty = {};
    let total = 0;
    let boxes = 0;
    for (const c of colors) {
      qty[c.idx] = {};
      for (const s of sizes) qty[c.idx][s] = 0;
    }
    for (const p of list) {
      boxes += p.boxes;
      total += p.total;
      for (const c of colors) for (const s of sizes) qty[c.idx][s] += p.qty[c.idx][s];
    }
    return { qty, total, boxes };
  }

  /**
   * 一种分数的箱数和数量。
   * 正配：箱数 = ⌈目标 ÷ 每箱件数⌉，每色每码 = 配比 × 箱数（一箱里装齐所有色组的配比）。
   * 非正配：数量手填，箱数 = ⌈合计 ÷ 每箱件数⌉。
   */
  function packingQty(p, colors, sizes, perBox) {
    const qty = {};
    let total = 0;
    let boxes = 0;
    if (p.mode === "ratio") {
      boxes = perBox > 0 ? Math.ceil(num(p.target) / perBox) : 0;
      for (const c of colors) {
        qty[c.idx] = {};
        for (const s of sizes) {
          const v = num(c.ratio && c.ratio[s]) * boxes;
          qty[c.idx][s] = v;
          total += v;
        }
      }
    } else {
      for (const c of colors) {
        const row = (p.qty && p.qty[c.idx]) || {};
        qty[c.idx] = {};
        for (const s of sizes) {
          const v = num(row[s]);
          qty[c.idx][s] = v;
          total += v;
        }
      }
      boxes = perBox > 0 ? Math.ceil(total / perBox) : 0;
    }
    return { packingId: p.packingId, name: p.name, code: p.code, pack: p.pack, mode: p.mode, boxes, qty, total };
  }

  function computeQuantities(doc) {
    const sizes = doc.sizes || [];
    const colors = doc.colors || [];
    const perBox = colors.reduce((t, c) => t + sumSizes(c.ratio, sizes), 0);

    const packings = (doc.packings || []).map((p) => packingQty(p, colors, sizes, perBox));
    const bag = addUp(packings.filter((p) => p.pack === "bag"), colors, sizes);
    const box = addUp(packings.filter((p) => p.pack === "box"), colors, sizes);
    const cut = addUp([bag, box], colors, sizes);
    delete cut.boxes;

    const colorRows = colors.map((c) => {
      const order = sumSizes(cut.qty[c.idx], sizes);
      return { idx: c.idx, name: c.name, ratioTotal: sumSizes(c.ratio, sizes), order, ship: order + num(c.extraCut), extraCut: num(c.extraCut) };
    });

    // 跟 Excel 一样：加裁全部算在胶袋上，纸盒出运数 = 纸盒订单数
    const all = { order: colorRows.reduce((t, c) => t + c.order, 0), ship: colorRows.reduce((t, c) => t + c.ship, 0) };
    const boxBasis = { order: box.total, ship: box.total };
    const bagBasis = { order: all.order - boxBasis.order, ship: all.ship - boxBasis.ship };
    const byColor = {};
    for (const c of colorRows) byColor[c.idx] = { order: c.order, ship: c.ship };

    return {
      perBox,
      packings,
      bag,
      box,
      cut,
      totalBoxes: bag.boxes + box.boxes,
      colors: colorRows,
      basis: { all, bag: bagBasis, box: boxBasis, color: byColor },
    };
  }

  const api = { computeQuantities, num, MAX_COLORS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign((globalThis.ERP_CALC = globalThis.ERP_CALC || {}), api);
})();
