"use strict";
// 货号第 4 步「成本」：胶袋决算、纸盒决算怎么来的（面料、车缝辅料按每件摊，包装 / 印绣花 / 工费各自的单件成本），订料、领料金额合计。只看，在物料里改。

function vStyleCost() {
  const se = state.se, d = se.doc, c = se.calc.costing;
  const n2 = (v) => money(v).slice(1); // 算出来的金额一律两位小数
  const stat = (k, v) => `<div class="stat"><div class="stat-k">${k}</div><div class="stat-v">${v}</div></div>`;
  // 包装、印绣花、工费：每条一行，算进胶袋 / 纸盒的写单件成本
  const extras = d.materials.map((m, i) => ({ m, cost: se.calc.materials[i].lines.reduce((t, l) => t + l.unitCost, 0) }))
    .filter(({ m }) => m.kind !== "fabric" && m.kind !== "sewing");
  const row = (name, bag, box, cls = "") => `<tr class="${cls}"><td>${name}</td><td class="r">${bag}</td><td class="r">${box}</td></tr>`;
  const rows = row("面料成本（每件）", n2(c.fabricPerPc), n2(c.fabricPerPc))
    + row("车缝辅料成本（每件）", n2(c.sewingPerPc), n2(c.sewingPerPc))
    + extras.map(({ m, cost }) => row(esc(matTitle(m)), m.inBagCost ? n2(cost) : "—", m.inBoxCost ? n2(cost) : "—")).join("");
  return `<section class="group"><div class="stat-row">
      ${stat("胶袋决算", `${n2(c.bagCost)}<small>元/件</small>`)}${stat("纸盒决算", `${n2(c.boxCost)}<small>元/件</small>`)}
      ${stat("订料金额合计", money(c.orderAmountTotal))}${stat("领料金额合计", money(c.pickAmountTotal))}
    </div>${c.estimated ? `<div class="hint" style="padding:8px 4px 0">有面料还没填领料数，面料成本先按订料数算的。</div>` : ""}</section>
    <section class="group"><div class="group-title">决算拆解</div><div class="card"><div class="tbl-wrap"><table class="tbl cost-tbl">
      <thead><tr><th>项目</th><th class="r">胶袋</th><th class="r">纸盒</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td><b>决算</b></td><td class="r"><b>${n2(c.bagCost)}</b></td><td class="r"><b>${n2(c.boxCost)}</b></td></tr></tfoot>
    </table></div></div></section>`;
}
