"use strict";
// 货号第 4 步「领料与成本」：胶袋决算、纸盒决算的拆解，订料/领料金额合计；
// 每条物料到料后在这里填领料数（面料还有实发匹数）、附加费用，决算跟着实时变。

function vStyleCost() {
  const se = state.se, d = se.doc, c = se.calc, k = c.costing;
  const card = (title, extrasKey, totalKey) => `<div class="cost-card"><div class="k">${title}（每件）</div>
    <div class="v" data-c="costing.${totalKey}" data-f="unit">${unitMoney(k[totalKey])}</div>
    <div class="parts">面料 <span data-c="costing.fabricPerPc" data-f="unit"></span><br>车缝辅料 <span data-c="costing.sewingPerPc" data-f="unit"></span><br>
      包装 + 印花 + 工费 <span data-c="costing.${extrasKey}" data-f="unit"></span></div></div>`;
  const colorText = (m, l) => (l.colorIdx ? `VAR.${l.colorIdx} ${l.color || (d.colors.find((x) => x.idx === l.colorIdx) || {}).name || ""}`
    : l.color || ERP_CALC.BASIS[m.basis]);

  const groups = KIND_ORDER.map((kind) => {
    const rows = d.materials.flatMap((m, i) => (m.kind !== kind ? [] : m.lines.map((l, j) => {
      const p = `materials.${i}.lines.${j}`;
      const name = `<div class="cl-name"><b>${esc(matTitle(m))}</b><span class="muted">${esc(colorText(m, l))}</span></div>`;
      if (kind === "labor") {
        return `<div class="cl-row">${name}<div class="cl-nums"><span data-c="${p}.orderMat" data-f="int"></span> ${esc(m.unit || "")} ×
          ${l.price == null ? "单价待填" : money(l.price)} = <b data-c="${p}.orderAmount" data-f="money"></b></div></div>`;
      }
      return `<div class="cl-row">${name}
        <div class="cl-nums">订料 <b data-c="${p}.orderMat"></b> · 用料 <b data-c="${p}.useMat"></b> · 余欠 <b data-c="${p}.surplus"></b> ${esc(m.unit || "")}</div>
        <div class="cl-ins">
          ${kind === "fabric" ? `<label><span>实发匹数</span><input class="in" value="${vOf(l.bolts)}" ${numAttr(`${p}.bolts`)}></label>` : ""}
          <label><span>领料数</span><input class="in" value="${vOf(l.picked)}" data-ph="${p}.picked" data-f="n3"
            placeholder="默认 ${fmtNum(c.materials[i].lines[j].picked)}" ${numAttr(`${p}.picked`)}></label>
          <label><span>附加费用</span><input class="in" value="${vOf(l.extraFee)}" placeholder="0" ${numAttr(`${p}.extraFee`)}></label>
          <label><span>领料金额</span><div class="in calc" data-c="${p}.pickAmount" data-f="money"></div></label>
        </div></div>`;
    })));
    return rows.length ? `<section class="group"><div class="group-title">${kind === "labor" ? "工费" : ERP_CALC.KINDS[kind]}</div>
      <div class="card">${rows.join("")}</div></section>` : "";
  }).join("");

  return `<div class="warn-box" style="margin:0 0 16px" data-est="costing.estimated" ${k.estimated ? "" : "hidden"}>面料还有领料数没填，下面的成本按订料数估的，是「预估」。</div>
    <section class="group"><div class="cost-big">${card("胶袋决算", "bagExtras", "bagCost")}${card("纸盒决算", "boxExtras", "boxCost")}</div></section>
    <section class="group"><div class="stat-row" style="grid-template-columns:repeat(2,minmax(0,1fr))">
      <div class="stat"><div class="stat-k">订料金额合计</div><div class="stat-v" style="font-size:var(--fs-lg)" data-c="costing.orderAmountTotal" data-f="money"></div></div>
      <div class="stat"><div class="stat-k">领料金额合计</div><div class="stat-v" style="font-size:var(--fs-lg)" data-c="costing.pickAmountTotal" data-f="money"></div></div>
    </div></section>
    ${groups || `<div class="card">${emptyHtml("还没有物料", "style")}</div>`}`;
}
