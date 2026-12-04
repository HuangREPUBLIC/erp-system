"use strict";
// 货号第 4 步「领料与成本」：胶袋决算、纸盒决算的拆解，订料/领料金额合计；
// 领料分批发：每条物料每批填日期、匹数（面料）、领料数、附加费用（少量领料的差价），每批金额自动算，
// 合计那行就是实发匹数、领料数、领料金额，决算跟着实时变。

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
        <div class="cl-nums">订料 <b data-c="${p}.orderMat"></b> · 用料 <b data-c="${p}.useMat"></b> · 余欠 <b data-c="${p}.surplus"></b> ${esc(m.unit || "")}
          · 单价 ${l.price == null ? "待填" : money(l.price)}</div>
        ${batchTableHtml(m, i, j)}</div>`;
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

/** 一条物料的领料批次：一批都还没有时给一行空的（填了才算第 1 批）；右边「＋」再加一批 */
function batchTableHtml(m, i, j) {
  const p = `materials.${i}.lines.${j}`;
  const l = state.se.doc.materials[i].lines[j];
  const fabric = m.kind === "fabric";
  const saved = Array.isArray(l.batches) ? l.batches : [];
  const rows = saved.length ? saved : [{}];
  const tr = (b, k) => {
    const bp = `${p}.batches.${k}`;
    const last = k === rows.length - 1;
    return `<tr>
      <td class="bt-no">第 ${k + 1} 批</td>
      <td class="bt-d" data-l="日期"><input class="in bt-date" type="date" value="${vOf(b.date)}" aria-label="第 ${k + 1} 批日期" ${seAttr(`${bp}.date`)}></td>
      ${fabric ? `<td class="bt-f" data-l="匹数"><input class="in" value="${vOf(b.bolts)}" placeholder="0" aria-label="第 ${k + 1} 批匹数" ${numAttr(`${bp}.bolts`)}></td>` : ""}
      <td class="bt-f" data-l="领料数"><input class="in" value="${vOf(b.picked)}" aria-label="第 ${k + 1} 批领料数" ${rows.length === 1
        ? `data-ph="${p}.picked" data-f="n3" placeholder="默认"` : `placeholder="0"`} ${numAttr(`${bp}.picked`)}></td>
      <td class="bt-f" data-l="附加费用"><input class="in" value="${vOf(b.extraFee)}" placeholder="0" aria-label="第 ${k + 1} 批附加费用" ${numAttr(`${bp}.extraFee`)}></td>
      <td class="r bt-amt" data-l="金额" data-c="${p}.batchAmounts.${k}" data-f="money"></td>
      <td class="bt-act">${rows.length > 1 ? `<button type="button" class="icon-btn sm" onclick="A.seBatchDel(${i},${j},${k})" aria-label="删掉第 ${k + 1} 批" title="删掉这批">${icon("close")}</button>` : ""}${
        last ? `<button type="button" class="icon-btn sm bt-add" onclick="A.seBatchAdd(${i},${j})" aria-label="再加一批" title="再加一批">${icon("plus")}</button>` : ""}</td>
    </tr>`;
  };
  return `<div class="tbl-wrap"><table class="bt-tbl${fabric ? "" : " nf"}">
    <thead><tr><th>批次</th><th>日期</th>${fabric ? "<th>匹数</th>" : ""}<th>领料数</th><th>附加费用</th><th class="r">金额</th><th></th></tr></thead>
    <tbody>${rows.map(tr).join("")}</tbody>
    <tfoot><tr><td class="bt-sum">合计</td><td></td>
      ${fabric ? `<td><span class="bt-k">实发</span><b data-c="${p}.bolts"></b></td>` : ""}
      <td data-l="领料"><b data-c="${p}.picked"></b><span class="est" data-est="${p}.pickedDefault" hidden>预估</span></td>
      <td data-l="附加" data-c="${p}.extraFee" data-f="money"></td>
      <td class="r" data-l="金额"><b data-c="${p}.pickAmount" data-f="money"></b></td><td></td></tr></tfoot>
  </table></div>`;
}

const todayStr = () => {
  const d = new Date(), z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
};
const emptyBatch = (date = "") => ({ date, bolts: null, picked: null, extraFee: null });

Object.assign(A, {
  seBatchAdd(i, j) {
    const l = state.se.doc.materials[i].lines[j];
    if (!Array.isArray(l.batches)) l.batches = [];
    if (!l.batches.length) l.batches.push(emptyBatch()); // 页面上那行空的先落成第 1 批
    l.batches.push(emptyBatch(todayStr()));
    seTouch();
    render();
  },
  seBatchDel(i, j, k) {
    state.se.doc.materials[i].lines[j].batches.splice(k, 1);
    seTouch();
    render();
  },
});
