"use strict";
// 决算（每件成本），对应 Excel 总表「胶袋决算」「纸盒决算」两行：
//   面料成本 = Σ面料领料金额 ÷ 全部出运数；车缝辅料成本同理；
//   胶袋决算 = 勾了「计入胶袋」的包装/印花/工费单件成本之和 + 面料成本 + 车缝辅料成本；纸盒同理。
(function () {
  function computeCosting(doc, q, mats) {
    const ship = q.basis.all.ship;
    let fabricAmount = 0;
    let sewingAmount = 0;
    let bagExtras = 0;
    let boxExtras = 0;
    let orderAmountTotal = 0;
    let pickAmountTotal = 0;
    let estimated = false;

    (doc.materials || []).forEach((m, i) => {
      for (const l of mats[i].lines) {
        orderAmountTotal += l.orderAmount;
        pickAmountTotal += l.pickAmount;
        if (m.kind === "fabric") {
          fabricAmount += l.pickAmount;
          // 面料是成本大头，领料数没填就只能按订料数估，决算要提醒
          if (l.pickedDefault) estimated = true;
        } else if (m.kind === "sewing") {
          sewingAmount += l.pickAmount;
        } else {
          if (m.inBagCost) bagExtras += l.unitCost;
          if (m.inBoxCost) boxExtras += l.unitCost;
        }
      }
    });

    const fabricPerPc = ship > 0 ? fabricAmount / ship : 0;
    const sewingPerPc = ship > 0 ? sewingAmount / ship : 0;
    return {
      fabricAmount, sewingAmount, fabricPerPc, sewingPerPc, bagExtras, boxExtras,
      bagCost: bagExtras + fabricPerPc + sewingPerPc,
      boxCost: boxExtras + fabricPerPc + sewingPerPc,
      orderAmountTotal, pickAmountTotal, estimated,
    };
  }

  const api = { computeCosting };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign((globalThis.ERP_CALC = globalThis.ERP_CALC || {}), api);
})();
