"use strict";
// 货号第 4 步「成本」（原来叫出库与成本、领料，导出的表里还叫领料数）：胶袋决算、纸盒决算的拆解，订料/出库金额合计；
// 出库分批：照入库带下来的那批（po）日期、出库数只看（在季节的「采购出库」里改、保存），这里填匹数（面料）、附加费用（少量领料的差价）；
// 用别的单的库存：再加一批，挑来源（别的采购订单里剩的库存），填日期、出库数。每批金额自动算，合计那行就是实发匹数、出库数、出库金额，决算跟着实时变。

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
        return `<div class="cl-row">${name}<div class="cl-nums"><span data-c="${p}.orderMat" data-f="q" data-m="${i}"></span> ${esc(m.unit || "")} ×
          ${l.price == null ? "单价待填" : priceText(l.price)} = <b data-c="${p}.orderAmount" data-f="money"></b></div></div>`;
      }
      return `<div class="cl-row">${name}
        <div class="cl-nums">订料 <b data-c="${p}.orderMat" data-f="q" data-m="${i}"></b> · 用料 <b data-c="${p}.useMat" data-f="q" data-m="${i}"></b>
          · 余欠 <b data-c="${p}.surplus" data-f="q" data-m="${i}"></b> ${esc(m.unit || "")}
          · 单价 ${l.price == null ? "待填" : priceText(l.price)}</div>
        ${batchTableHtml(m, i, j)}</div>`;
    })));
    return rows.length ? `<section class="group k-${kind}"><div class="group-title">${kind === "labor" ? "工费" : ERP_CALC.KINDS[kind]}</div>
      <div class="card">${rows.join("")}</div></section>` : "";
  }).join("");

  return `<div class="warn-box" style="margin:0 0 16px" data-est="costing.estimated" ${k.estimated ? "" : "hidden"}>面料还有出库数没填，下面的成本按订料数估的，是「预估」。</div>
    <section class="group"><div class="cost-big">${card("胶袋决算", "bagExtras", "bagCost")}${card("纸盒决算", "boxExtras", "boxCost")}</div></section>
    <section class="group"><div class="stat-row" style="grid-template-columns:repeat(2,minmax(0,1fr))">
      <div class="stat"><div class="stat-k">订料金额合计</div><div class="stat-v" style="font-size:var(--fs-lg)" data-c="costing.orderAmountTotal" data-f="money"></div></div>
      <div class="stat"><div class="stat-k">出库金额合计</div><div class="stat-v" style="font-size:var(--fs-lg)" data-c="costing.pickAmountTotal" data-f="money"></div></div>
    </div></section>
    ${groups || `<div class="card">${emptyHtml("还没有物料", "style")}</div>`}`;
}

/** 出库来源：默认这条物料自己的采购订单；可以挑别的采购订单里同名同色同单位还有库存的 */
function batchSrcHtml(m, l, b, i, j, k) {
  const own = l.poId ? state.se.poNos[l.poId] || "" : "";
  const cur = b.src || "";
  const list = [["", own ? `${own}（本单）` : "—"]];
  for (const it of stockFor(m.kind, m.name || m.label, l.color, m.unit, l.poId || null)) {
    list.push([it.poId, `${it.poNo} · ${it.contractNo} · 库存 ${qtyText(it.qty, it.unit)}${it.unit}`]);
  }
  if (cur && !list.some(([v]) => v === cur)) {
    const o = stockOrderOf(cur);
    list.push([cur, o ? `${o.poNo} · ${o.contractNo}` : "（找不到这张采购合同）"]);
  }
  return `<select class="in bt-src" aria-label="第 ${k + 1} 批来源" onchange="A.seBatchSrc(${i},${j},${k},this.value)">
    ${list.map(([v, t]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
}

/** 一条物料的出库批次：一批都还没有时给一行空的（填了才算第 1 批）；右边「＋」再加一批 */
function batchTableHtml(m, i, j) {
  const p = `materials.${i}.lines.${j}`;
  const l = state.se.doc.materials[i].lines[j];
  const fabric = m.kind === "fabric";
  const saved = Array.isArray(l.batches) ? l.batches : [];
  const rows = saved.length ? saved : [{}];
  const tr = (b, k) => {
    const bp = `${p}.batches.${k}`;
    const last = k === rows.length - 1;
    const fromIn = !!b.po; // 照入库带下来的：日期、出库数在采购出库里改
    const inNo = fromIn ? state.se.poNos[b.po] || "" : "";
    return `<tr>
      <td class="bt-no">第 ${k + 1} 批</td>
      <td class="bt-d" data-l="日期">${fromIn ? `<span class="bt-ro">${esc(b.date || "—")}</span>`
        : `<input class="in bt-date" type="date" max="${todayStr()}" value="${vOf(b.date)}" aria-label="第 ${k + 1} 批日期" ${seAttr(`${bp}.date`)}>`}</td>
      ${fabric ? `<td class="bt-f" data-l="匹数"><input class="in" value="${vOf(b.bolts)}" placeholder="0" aria-label="第 ${k + 1} 批匹数" ${numAttr(`${bp}.bolts`)}></td>` : ""}
      <td class="bt-f" data-l="出库数">${fromIn
        ? `<span class="bt-ro">${b.picked === null || b.picked === undefined ? "—" : qtyText(b.picked, m.unit)}</span>${typeof b.ref === "number" ? diffHtml(b.picked, b.ref, m.unit) : ""}${
          b.auto || b.open ? `<span class="tag warn ck-tag">未保存</span>` : ""}`
        : `<input class="in" value="${vOf(b.picked)}" aria-label="第 ${k + 1} 批出库数" ${rows.length === 1
          ? `data-ph="${p}.picked" data-f="q" data-m="${i}" placeholder="默认"` : `placeholder="0"`} ${numAttr(`${bp}.picked`)}>`}</td>
      <td class="bt-f" data-l="附加费用"><input class="in" value="${vOf(b.extraFee)}" placeholder="0" aria-label="第 ${k + 1} 批附加费用" ${numAttr(`${bp}.extraFee`)}></td>
      <td class="bt-s" data-l="来源">${fromIn ? `<span class="bt-ro">${esc(inNo ? `${inNo}（入库）` : "入库")}</span>` : batchSrcHtml(m, l, b, i, j, k)}</td>
      <td class="r bt-amt" data-l="金额" data-c="${p}.batchAmounts.${k}" data-f="money"></td>
      <td class="bt-act">${rows.length > 1 && !fromIn ? `<button type="button" class="icon-btn sm" onclick="A.seBatchDel(${i},${j},${k})" aria-label="删掉第 ${k + 1} 批" title="删掉这批">${icon("close")}</button>` : ""}${
        last ? `<button type="button" class="icon-btn sm bt-add" onclick="A.seBatchAdd(${i},${j})" aria-label="再加一批" title="再加一批">${icon("plus")}</button>` : ""}</td>
    </tr>`;
  };
  return `<div class="tbl-wrap"><table class="bt-tbl${fabric ? "" : " nf"}">
    <thead><tr><th>批次</th><th>日期</th>${fabric ? "<th>匹数</th>" : ""}<th>出库数</th><th>附加费用</th><th>来源</th><th class="r">金额</th><th></th></tr></thead>
    <tbody>${rows.map(tr).join("")}</tbody>
    <tfoot><tr><td class="bt-sum">合计</td><td></td>
      ${fabric ? `<td><span class="bt-k">实发</span><b data-c="${p}.bolts"></b></td>` : ""}
      <td data-l="出库"><b data-c="${p}.picked" data-f="q" data-m="${i}"></b><span class="est" data-est="${p}.pickedDefault" hidden>预估</span></td>
      <td data-l="附加" data-c="${p}.extraFee" data-f="money"></td><td></td>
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
  /** 选出库来源（空 = 这条物料自己的采购订单）；页面上那行空的先落成第 1 批 */
  seBatchSrc(i, j, k, v) {
    const l = state.se.doc.materials[i].lines[j];
    if (!Array.isArray(l.batches)) l.batches = [];
    if (!l.batches[k]) l.batches[k] = emptyBatch();
    if (v) l.batches[k].src = v;
    else delete l.batches[k].src;
    delete l.batches[k].auto;
    seTouch();
    render();
  },
});
