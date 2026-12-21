"use strict";
// 货号第 4 步「成本」：胶袋决算、纸盒决算怎么来的（面料、车缝辅料每种料一行：单价 × 单耗 = 每件；包装 / 印绣花 / 工费各自的单件成本），
// 胶袋 / 纸盒预算（面料按订料金额 ÷ 订单数），面料订料、领料金额合计。只看，在物料里改。「导出成本表」只导这个货号的成本表（照原来的 Excel）。

function vStyleCost() {
  const se = state.se, c = se.calc.costing;
  const n2 = (v) => money(v).slice(1); // 算出来的金额一律两位小数
  const stat = (k, v) => `<div class="stat"><div class="stat-k">${k}</div><div class="stat-v">${v}</div></div>`;
  const row = (name, price, use, bag, box, cls = "") => `<tr class="${cls}"><td>${name}</td><td class="r">${price}</td><td class="r">${use}</td><td class="r">${bag}</td><td class="r">${box}</td></tr>`;
  const itemRow = (it, cls = "cost-item") => {
    const m = se.doc.materials[it.i];
    const sub = [it.part, it.colors.join("、"), it.fee > 0 && it.kind !== "fabric" ? `含附加费用 ${n2(it.fee)}` : ""].filter(Boolean).join(" · ");
    const name = `${esc(it.name || matTitle(m))}${sub ? `<div class="muted cost-sub">${esc(sub)}</div>` : ""}`;
    const price = it.prices.length ? it.prices.map(priceText).join("/") : "—";
    const use = `${fmtNum(it.use, 4)}<small> ${esc(m.unit || "")}</small>`;
    return row(name, price, use, it.bag ? n2(it.cost) : "—", it.box ? n2(it.cost) : "—", cls);
  };
  // 面料、车缝辅料、包装辅料、印绣花：先一行合计（胶袋 / 纸盒各算各的），默认收起，点这行展开各种料（记在这台电脑上）
  const group = (kind, title) => {
    const list = c.items.filter((it) => it.kind === kind), key = `costOpen.${kind}`, open = folded(key);
    if (!list.length) return "";
    const sum = (f) => list.reduce((t, it) => t + (it[f] ? it.cost : 0), 0);
    const head = `<button type="button" class="cost-tog" aria-expanded="${open}" onclick="A.costFold('${key}')">${icon("chevron")}<b>${title}</b><span class="muted">${list.length} 种</span></button>`;
    return row(head, "", "", `<b>${n2(sum("bag"))}</b>`, `<b>${n2(sum("box"))}</b>`, "cost-group") + (open ? list.map((it) => itemRow(it)).join("") : "");
  };
  // 工费不分组，一种一行加粗
  const rows = group("fabric", "面料成本（每件）") + group("sewing", "车缝辅料成本（每件）")
    + group("packing", "包装辅料成本（每件）") + group("print", "印绣花成本（每件）")
    + c.items.filter((it) => !["fabric", "sewing", "packing", "print"].includes(it.kind)).map((it) => itemRow(it, "cost-labor")).join("");
  return `<section class="group"><div class="stat-row">
      ${stat("胶袋预算", `${n2(c.bagBudget)}<small>元/件</small>`)}${stat("胶袋决算", `${n2(c.bagCost)}<small>元/件</small>`)}
      ${stat("纸盒预算", `${n2(c.boxBudget)}<small>元/件</small>`)}${stat("纸盒决算", `${n2(c.boxCost)}<small>元/件</small>`)}
      ${stat("面料订料金额合计", money(c.orderAmountTotal))}${stat("面料领料金额合计", money(c.pickAmountTotal))}
    </div>${c.estimated ? `<div class="hint" style="padding:8px 4px 0">有面料还没填领料数，面料成本先按订料数算的。</div>` : ""}</section>
    <section class="group"><div class="group-title cost-title">决算拆解
      <button type="button" class="act-btn ghost" onclick="A.costExport()">${icon("download")}导出成本表</button></div>
      <div class="card"><div class="tbl-wrap"><table class="tbl cost-tbl">
      <thead><tr><th>项目</th><th class="r">单价</th><th class="r">单耗</th><th class="r">胶袋</th><th class="r">纸盒</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="3">预算</td><td class="r">${n2(c.bagBudget)}</td><td class="r">${n2(c.boxBudget)}</td></tr>
        <tr><td colspan="3"><b>决算</b></td><td class="r"><b>${n2(c.bagCost)}</b></td><td class="r"><b>${n2(c.boxCost)}</b></td></tr></tfoot>
    </table></div></div></section>`;
}

Object.assign(A, {
  costFold(key) { setFold(key, !folded(key)); render(); },
  /** 导出成本表：只导这个货号（整个订单的在订单信息「导出整个订单」里勾） */
  costExport() {
    const c = state.se.contract, sid = state.se.id;
    if (!c) return;
    const qs = new URLSearchParams({ types: "cost", styles: sid });
    previewExport(`${state.se.doc.artNo} 成本表`, "contract", { id: c.id, types: "cost", styles: sid }, `/contracts/${c.id}/export?${qs}`);
  },
});
