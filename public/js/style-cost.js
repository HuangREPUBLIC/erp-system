"use strict";
// 货号第 4 步「成本」：胶袋、纸盒的预算和决算怎么来的，两个并排、每列从上加到下（面料每个色组一行，车缝辅料每种料一行、单价不一样的拆开，拆开的前面标 VAR.几；包装 / 印绣花 / 工费各自的单件成本），
// 胶袋 / 纸盒预算（面料按 确认单耗 × 单价、各色组订单数平均，含附加费用），面料订料、领料金额合计。只看，在物料里改。「导出成本表」只导这个货号的成本表（照原来的 Excel）。

function vStyleCost() {
  const se = state.se, c = se.calc.costing;
  const n2 = (v) => money(v).replace("¥", ""); // 算出来的金额一律两位小数
  const stat = (k, v) => `<div class="stat"><div class="stat-k">${k}</div><div class="stat-v">${v}</div></div>`;
  // cells = [胶袋预算, 胶袋决算, 纸盒预算, 纸盒决算]
  const row = (name, price, use, cells, cls = "") => `<tr class="${cls}"><td>${name}</td><td class="r d-only">${price}</td><td class="r d-only">${use}</td>${cells.map((v) => `<td class="r">${v}</td>`).join("")}</tr>`;
  const itemRow = (it, cls = "cost-item") => {
    const m = se.doc.materials[it.i];
    const sub = [it.part, it.colors.join("、"), it.fee > 0 && it.kind !== "fabric" ? `含附加费用 ${n2(it.fee)}` : ""].filter(Boolean).join(" · ");
    const price = it.prices.length ? it.prices.map(priceText).join("/") : "—";
    const use = `${fmtNum(it.use, 4)}<small> ${esc(m.unit || "")}</small>`;
    const text = `${esc(it.name || matTitle(m))}${sub ? `<div class="muted cost-sub">${esc(sub)}</div>` : ""}<div class="muted cost-sub m-only">${price} × ${use}</div>`;
    const name = it.vars.length ? `<div class="cost-var"><span class="mc-var">${it.vars.map((v) => `VAR.${v}`).join("、")}</span><div>${text}</div></div>` : text;
    return row(name, price, use, ["bag", "box"].flatMap((f) => (it[f] ? [n2(it.budget), n2(it.cost)] : ["—", "—"])), cls);
  };
  // 面料、车缝辅料、包装辅料、印绣花：先一行合计（胶袋 / 纸盒各算各的），默认收起，点这行展开各种料（记在这台电脑上）
  const group = (kind, title) => {
    const list = c.items.filter((it) => it.kind === kind), key = `costOpen.${kind}`, open = folded(key);
    if (!list.length) return "";
    const sum = (f, k) => `<b>${n2(list.reduce((t, it) => t + (it[f] ? it[k] : 0), 0))}</b>`;
    const head = `<button type="button" class="cost-tog" aria-expanded="${open}" onclick="A.costFold('${key}')">${icon("chevron")}<b>${title}<span class="d-only">（每件）</span></b><span class="muted d-only">${new Set(list.map((it) => it.i)).size} 种</span></button>`;
    return row(head, "", "", [sum("bag", "budget"), sum("bag", "cost"), sum("box", "budget"), sum("box", "cost")], "cost-group") + (open ? list.map((it) => itemRow(it)).join("") : "");
  };
  // 工费不分组，一种一行加粗
  const rows = group("fabric", "面料成本") + group("sewing", "车缝辅料成本")
    + group("packing", "包装辅料成本") + group("print", "印绣花成本")
    + c.items.filter((it) => !["fabric", "sewing", "packing", "print"].includes(it.kind)).map((it) => itemRow(it, "cost-labor")).join("");
  return `<section class="group"><div class="stat-row six">
      ${stat("胶袋预算", `${n2(c.bagBudget)}<small>元/件</small>`)}${stat("胶袋决算", `${n2(c.bagCost)}<small>元/件</small>`)}
      ${stat("纸盒预算", `${n2(c.boxBudget)}<small>元/件</small>`)}${stat("纸盒决算", `${n2(c.boxCost)}<small>元/件</small>`)}
      ${stat("面料订料金额合计", money(c.orderAmountTotal))}${stat("面料领料金额合计", money(c.pickAmountTotal))}
    </div></section>
    <section class="group"><div class="group-title cost-title">成本拆解
      <button type="button" class="act-btn ghost" onclick="A.costExport()">${icon("download")}导出成本表</button></div>
      <div class="card"><div class="tbl-wrap"><table class="tbl cost-tbl">
      <thead><tr><th>项目</th><th class="r d-only">单价</th><th class="r d-only">单耗</th><th class="r">胶袋预算</th><th class="r">胶袋决算</th><th class="r">纸盒预算</th><th class="r">纸盒决算</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td><b>合计</b></td><td class="d-only"></td><td class="d-only"></td>${[c.bagBudget, c.bagCost, c.boxBudget, c.boxCost].map((v) => `<td class="r"><b>${n2(v)}</b></td>`).join("")}</tr></tfoot>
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
