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
    // 实裁数、出运数（件数）：格子没改过就照上一行带入（实裁照订单、出运照实裁）
    const inEff = {}, shipEff = {};
    let inTotal = 0, shipTotal = 0;
    for (const c of colors) {
      const ia = (p.inQty && p.inQty[c.idx]) || {}, sa = (p.shipQty && p.shipQty[c.idx]) || {};
      inEff[c.idx] = {};
      shipEff[c.idx] = {};
      for (const s of sizes) {
        const iv = ia[s] === null || ia[s] === undefined || ia[s] === "" ? qty[c.idx][s] : num(ia[s]);
        const sv = sa[s] === null || sa[s] === undefined || sa[s] === "" ? iv : num(sa[s]);
        inEff[c.idx][s] = iv;
        shipEff[c.idx][s] = sv;
        inTotal += iv;
        shipTotal += sv;
      }
    }
    return { packingId: p.packingId, name: p.name, code: p.code, pack: p.pack, mode: p.mode, boxes, qty, total, inEff, shipEff, inTotal, shipTotal };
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
    // 实裁件数（结构同 bag / box / cut 的 qty）：物料的实裁需要按它算
    const inOf = (pack) => addUp(packings.filter((p) => p.pack === pack).map((p) => ({ qty: p.inEff, total: p.inTotal, boxes: 0 })), colors, sizes);
    const bagIn = inOf("bag"), boxIn = inOf("box"), cutIn = addUp([bagIn, boxIn], colors, sizes);

    // 出运数 = 各分数的出运数（没改过照实裁，实裁没改过照订单）；用料、每件成本按它算（老表的「订单 + 加裁」就是实裁）
    const colorRows = colors.map((c) => {
      const order = sumSizes(cut.qty[c.idx], sizes);
      const ship = packings.reduce((t, p) => t + sumSizes(p.shipEff[c.idx], sizes), 0);
      return { idx: c.idx, name: c.name, ratioTotal: sumSizes(c.ratio, sizes), order, ship };
    });

    // 纸盒出运数 = 纸盒那几种分数的出运数，胶袋 = 全部 − 纸盒（老表的加裁导入时放进胶袋分数的实裁，跟 Excel 一样算在胶袋上）
    const all = { order: colorRows.reduce((t, c) => t + c.order, 0), ship: colorRows.reduce((t, c) => t + c.ship, 0), in: cutIn.total };
    const boxBasis = { order: box.total, ship: packings.filter((p) => p.pack === "box").reduce((t, p) => t + p.shipTotal, 0), in: boxIn.total };
    const bagBasis = { order: all.order - boxBasis.order, ship: all.ship - boxBasis.ship, in: all.in - boxBasis.in };
    // 按分数的箱数：各分数各自进位（订单、实裁、出运各算）
    const boxesOf = (n) => (perBox > 0 ? Math.ceil(n / perBox) : 0);
    const packBasis = { order: bag.boxes + box.boxes, in: packings.reduce((t, p) => t + boxesOf(p.inTotal), 0), ship: packings.reduce((t, p) => t + boxesOf(p.shipTotal), 0) };
    const byColor = {};
    for (const c of colorRows) byColor[c.idx] = { order: c.order, ship: c.ship, in: sumSizes(cutIn.qty[c.idx], sizes) };

    return {
      perBox,
      packings,
      bag,
      box,
      cut,
      bagIn,
      boxIn,
      cutIn,
      totalBoxes: bag.boxes + box.boxes,
      colors: colorRows,
      basis: { all, bag: bagBasis, box: boxBasis, pack: packBasis, color: byColor },
    };
  }

  const api = { computeQuantities, num, MAX_COLORS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign((globalThis.ERP_CALC = globalThis.ERP_CALC || {}), api);
})();
