"use strict";
// 决算（每件成本），对应 Excel 总表「胶袋决算」「纸盒决算」两行：
//   面料成本 = Σ面料领料金额 ÷ 全部出运数；车缝辅料成本同理；
//   胶袋决算 = 勾了「计入胶袋」的包装/印花/工费单件成本之和 + 面料成本 + 车缝辅料成本；纸盒同理。
// items 是拆解明细（成本页、成本表都用）：每条物料一项，面料 / 车缝辅料单价不一样的按单价拆开；
//   面料：同名的合成一行，单耗 = 各部位确认单耗相加，每件 = 领料金额（含附加费用）÷ 全部出运数（总数反推，不另列附加费用）；
//   车缝辅料：单耗 = 领料数 ÷ 全部出运数，每件 = 领料金额（含附加费用）÷ 全部出运数；
//   预算：面料每件换成 面料订料金额（含附加费用）÷ 全部订单数，别的同决算；订料 / 领料金额合计只算面料。
//   包装 / 印绣花 / 工费：单耗 = 确认单耗，每件 = 单件成本 + 附加费用 ÷ 全部出运数。
(function () {
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : Number(v) || 0);
  const priceOf = (l) => (l.price === null || l.price === undefined || l.price === "" ? null : num(l.price));

  function costItems(doc, mats, ship) {
    const per = (v) => (ship > 0 ? v / ship : 0);
    const items = [];
    (doc.materials || []).forEach((m, i) => {
      const ls = mats[i].lines;
      if (!ls.length) return;
      const name = m.kind === "labor" ? (m.basis === "box" ? "纸盒工费" : "胶袋工费") : m.name || m.label || ""; // 工费名字跟 kindLabel 一样
      const base = { i, kind: m.kind, name, part: m.part || "" };
      if (m.kind === "fabric") {
        // 面料同名的（不同部位、不同颜色、不同单价）合成一行：每件 = 领料总金额 ÷ 出运数反推，单耗 = 各部位确认单耗相加
        const hit = items.find((x) => x.kind === "fabric" && x.name === name);
        const it = hit || { ...base, part: "", parts: [], colors: [], prices: [], use: 0, fee: 0, cost: 0, bag: true, box: true };
        if (!hit) items.push(it);
        it.use += ls[0].confirmUse;
        ls.forEach((c, j) => {
          const l = m.lines[j] || {}, p = priceOf(l), part = l.part || m.part;
          if (p !== null && !it.prices.includes(p)) it.prices.push(p);
          if (part && !it.parts.includes(part)) it.parts.push(part);
          it.fee += per(c.extraFee); it.cost += per(c.pickAmount);
        });
        it.part = it.parts.join("、");
      } else if (m.kind === "sewing") {
        const groups = new Map();
        ls.forEach((c, j) => {
          const l = m.lines[j] || {}, p = priceOf(l);
          if (!groups.has(p)) groups.set(p, { price: p, use: 0, fee: 0, cost: 0, colors: [], parts: [] });
          const g = groups.get(p);
          g.use += per(c.picked); g.fee += per(c.extraFee); g.cost += per(c.pickAmount);
          if (l.color) g.colors.push(l.color);
          if (l.part && !g.parts.includes(l.part)) g.parts.push(l.part);
        });
        const split = groups.size > 1;
        for (const g of groups.values()) {
          items.push({ ...base, part: g.parts.join("、") || base.part, colors: split ? g.colors : [], prices: g.price === null ? [] : [g.price],
            use: g.use, fee: g.fee, cost: g.cost, bag: true, box: true });
        }
      } else {
        const prices = [...new Set(m.lines.map(priceOf).filter((p) => p !== null))].sort((a, b) => a - b);
        // 物料行上填的附加费用（版费、少量差价）摊到每件出运上
        const fee = ls.reduce((t, c) => t + per(c.extraFee), 0);
        items.push({ ...base, colors: [], prices, use: ls[0].costUse, fee, cost: ls.reduce((t, c) => t + c.unitCost, 0) + fee,
          bag: !!m.inBagCost, box: !!m.inBoxCost });
      }
    });
    return items;
  }

  function computeCosting(doc, q, mats) {
    const ship = q.basis.all.ship;
    let fabricAmount = 0;
    let sewingAmount = 0;
    let bagExtras = 0;
    let boxExtras = 0;
    let orderAmountTotal = 0; // 面料订料金额合计（只算面料）
    let pickAmountTotal = 0; // 面料领料金额合计
    let estimated = false;

    (doc.materials || []).forEach((m, i) => {
      for (const l of mats[i].lines) {
        if (m.kind === "fabric") {
          orderAmountTotal += l.orderAmount + l.extraFee; // 跟领料金额一样带上附加费用
          pickAmountTotal += l.pickAmount;
          fabricAmount += l.pickAmount;
          // 面料是成本大头，领料数没填就只能按订料数估，决算要提醒
          if (l.pickedDefault) estimated = true;
        } else if (m.kind === "sewing") {
          sewingAmount += l.pickAmount;
        } else {
          const fee = ship > 0 ? l.extraFee / ship : 0; // 附加费用摊到每件
          if (m.inBagCost) bagExtras += l.unitCost + fee;
          if (m.inBoxCost) boxExtras += l.unitCost + fee;
        }
      }
    });

    const fabricPerPc = ship > 0 ? fabricAmount / ship : 0;
    const sewingPerPc = ship > 0 ? sewingAmount / ship : 0;
    // 预算：面料换成 订料金额 ÷ 订单数，别的跟决算一样
    const order = q.basis.all.order;
    const fabricBudgetPerPc = order > 0 ? orderAmountTotal / order : 0;
    return {
      fabricPerPc, sewingPerPc, bagExtras, boxExtras, fabricBudgetPerPc,
      bagCost: bagExtras + fabricPerPc + sewingPerPc,
      boxCost: boxExtras + fabricPerPc + sewingPerPc,
      bagBudget: bagExtras + fabricBudgetPerPc + sewingPerPc,
      boxBudget: boxExtras + fabricBudgetPerPc + sewingPerPc,
      orderAmountTotal, pickAmountTotal, estimated, ship,
      items: costItems(doc, mats, ship),
    };
  }

  const api = { computeCosting };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign((globalThis.ERP_CALC = globalThis.ERP_CALC || {}), api);
})();
