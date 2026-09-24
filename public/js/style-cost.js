"use strict";
// 货号第 4 步「成本」：胶袋决算、纸盒决算的拆解，订料/领料金额合计，每条物料的余欠。

function vStyleCost() {
  const se = state.se, d = se.doc, c = se.calc, k = c.costing;
  const card = (title, extras, total) => `<div class="cost-card"><div class="k">${title}（每件）</div>
    <div class="v">${unitMoney(total)}</div>
    <div class="parts">面料 ${unitMoney(k.fabricPerPc)}<br>车缝辅料 ${unitMoney(k.sewingPerPc)}<br>包装 + 印花 + 工费 ${unitMoney(extras)}</div></div>`;
  const rows = d.materials.flatMap((m, i) => m.lines.map((l, j) => {
    const r = c.materials[i].lines[j];
    const color = l.colorIdx ? `VAR.${l.colorIdx} ${(d.colors.find((x) => x.idx === l.colorIdx) || {}).name || ""}` : ERP_CALC.BASIS[m.basis];
    return `<tr><td><b>${esc(m.name || m.label || kindLabel(m))}</b><div class="muted" style="font-size:var(--fs-cap)">${esc(kindLabel(m))} · ${esc(color)}</div></td>
      <td class="r">${fmtNum(r.orderMat)}</td><td class="r">${fmtNum(r.useMat)}</td>
      <td class="r">${m.kind === "labor" ? "—" : fmtNum(r.picked)}${r.pickedDefault && m.kind !== "labor" ? `<span class="est">默认</span>` : ""}</td>
      <td class="r ${r.surplus < 0 ? "neg" : ""}">${m.kind === "labor" ? "—" : fmtNum(r.surplus)}</td>
      <td class="r money">${money(r.orderAmount)}</td><td class="r money">${money(r.pickAmount)}</td></tr>`;
  })).join("");
  return `${k.estimated ? `<div class="warn-box" style="margin:0 0 16px">面料还有领料数没填，下面的成本是按订料数估的「预估」，填了领料数会自动更新。</div>` : ""}
    <section class="group"><div class="cost-big">${card("胶袋决算", k.bagExtras, k.bagCost)}${card("纸盒决算", k.boxExtras, k.boxCost)}</div></section>
    <section class="group"><div class="stat-row" style="grid-template-columns:repeat(2,minmax(0,1fr))">
      <div class="stat"><div class="stat-k">订料金额合计</div><div class="stat-v" style="font-size:var(--fs-lg)">${money(k.orderAmountTotal)}</div></div>
      <div class="stat"><div class="stat-k">领料金额合计</div><div class="stat-v" style="font-size:var(--fs-lg)">${money(k.pickAmountTotal)}</div></div>
    </div></section>
    <section class="group"><div class="group-title">每条物料</div><div class="card"><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>物料</th><th class="r">订料数</th><th class="r">用料数</th><th class="r">领料数</th><th class="r">余欠</th><th class="r">订料金额</th><th class="r">领料金额</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7" class="muted">还没有物料</td></tr>`}</tbody></table></div></div>
      <div class="hint">余欠 = 领料数 − 用料数，负数（红色）表示领的料不够。</div></section>`;
}
