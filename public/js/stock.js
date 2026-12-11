"use strict";
// 库存管理：库存只认采购入库和出库。一行 = 一张采购订单（合同号，追加单算在原单下）里的一种料；
// 库存 = 入库 − 出库 ± 盘点，金额 = 库存 × 入库均价。按季节看或全部一起看（同名同色排在一起，先用库存里剩的）；
// 点「明细」分入库、出库、盘点看；盘点后点「盘点」填实际数。照单带入、还没人核对的入库 / 出库标「未校正」。
// 这里也放库存提示（物料页、采购订单页、出库选来源）：别的采购订单里同类同名同色同单位还有库存。

const STOCK_KINDS = ["fabric", "sewing", "packing", "print"];
const stockZero = (it) => Math.abs(it.qty) < 1e-6;

LOADERS.stock = async () => {
  const r = await api("GET", "/stock");
  state.stock = { kind: "fabric", season: "", kw: "", open: null, tab: "in", showZero: false, ...(state.stock || {}), items: r.items };
};

/* ---------- 库存提示 ---------- */

async function loadStockAvail() {
  try { state.stockAvail = await api("GET", "/stock/available"); } catch (e) { /* 拿不到就不提示，不耽误页面 */ }
}
const stkNorm = (v) => String(v == null ? "" : v).trim();
/** 别的采购订单（不是 exceptPoId）里同类同名同色同单位、库存大于 0 的 */
function stockFor(kind, name, color, unit, exceptPoId) {
  const a = state.stockAvail;
  if (!a) return [];
  return a.items.filter((it) => it.kind === kind && it.name === stkNorm(name) && it.color === stkNorm(color)
    && it.unit === stkNorm(unit) && it.poId !== exceptPoId);
}
/** 「库存 120公斤」，鼠标放上去看在哪几张单 */
function stockTagHtml(list, unit) {
  if (!list.length) return "";
  const qty = list.reduce((t, it) => t + it.qty, 0);
  const title = list.map((it) => `${it.contractNo} ${it.poNo}：${qtyText(it.qty, it.unit)}${it.unit}`).join("\n");
  return `<span class="stk-hint" title="${esc(title)}">库存 ${qtyText(qty, unit)}${esc(unit || "")}</span>`;
}
/** 物料页：这条物料这个色组 */
const stockHintHtml = (m, l) => stockTagHtml(stockFor(m.kind, m.name || m.label, l.color, m.unit, l.poId || null), m.unit);
/** 原单 id → 编号、季节（出库来源显示用） */
const stockOrderOf = (id) => ((state.stockAvail && state.stockAvail.orders) || []).find((o) => o.id === id);

/* ---------- 库存管理页 ---------- */

/** 库存数：负的（出多了 / 欠）标红 */
function stockQtyHtml(qty, unit) {
  return `<span class="stk-q${qty < -1e-6 ? " bad" : ""}">${qtyText(qty, unit)}</span> ${esc(unit)}`;
}
const checkTag = (checked) => (checked ? "" : `<span class="tag warn ck-tag">未校正</span>`);

function stockDetailHtml(it) {
  const st = state.stock;
  const tabs = [["in", "入库", it.ins.length], ["out", "出库", it.outs.length], ["fix", "盘点", it.fixes.length]]
    .map(([k, label, n]) => `<button type="button" role="tab" class="${st.tab === k ? "on" : ""}" aria-selected="${st.tab === k}"
      onclick="event.stopPropagation();A.stockTab('${k}')">${label}<span class="seg-n">${n}</span></button>`).join("");
  let body;
  if (st.tab === "in") {
    body = it.ins.length ? `<table class="tbl stk-sub-tbl"><thead><tr><th>入库日期</th><th>订单号</th><th class="r">数量</th><th class="r">单价</th><th class="r">金额</th><th></th></tr></thead>
      <tbody>${it.ins.map((x) => `<tr><td>${esc(x.date || "—")}</td>
        <td><button type="button" class="stk-link" onclick="go('receipt','${x.poId}')">${esc(x.poNo)}</button></td>
        <td class="r">${qtyText(x.qty, it.unit)} ${esc(it.unit)}</td><td class="r">${priceText(x.price)}</td><td class="r">${money(x.amount)}</td>
        <td>${checkTag(x.checked)}</td></tr>`).join("")}</tbody></table>` : `<div class="stk-none">还没入库</div>`;
  } else if (st.tab === "out") {
    body = it.outs.length ? `<table class="tbl stk-sub-tbl"><thead><tr><th>出库日期</th><th>季节</th><th>货号</th><th>业务员</th><th>工厂</th><th class="r">数量</th><th></th></tr></thead>
      <tbody>${it.outs.map((x) => `<tr><td>${esc(x.date || "—")}</td><td>${esc(x.contractNo)}</td>
        <td><button type="button" class="stk-link" onclick="A.stockGo('${x.styleId}')">${esc(x.artNo)}</button> <span class="muted">第 ${x.batch} 批</span></td>
        <td>${esc(x.salesperson || "—")}</td><td>${esc(x.factory || "—")}</td>
        <td class="r">${qtyText(x.qty, it.unit)} ${esc(it.unit)}</td><td>${checkTag(x.checked)}</td></tr>`).join("")}</tbody></table>` : `<div class="stk-none">还没出库</div>`;
  } else {
    body = it.fixes.length ? `<table class="tbl stk-sub-tbl"><thead><tr><th>时间</th><th>谁</th><th class="r">盘点前</th><th class="r">实际</th></tr></thead>
      <tbody>${it.fixes.map((f) => `<tr><td>${esc(fmtAgo(f.at))}</td><td>${esc(f.userName || "")}</td>
        <td class="r">${qtyText(f.before, it.unit)}</td><td class="r"><b>${qtyText(f.after, it.unit)}</b> ${esc(it.unit)}</td></tr>`).join("")}</tbody></table>` : `<div class="stk-none">没盘点过</div>`;
  }
  return `<div class="stk-detail-in" onclick="event.stopPropagation()">
    <div class="stk-detail-bar"><span class="seg" role="tablist" aria-label="明细">${tabs}</span>
      <span class="stk-sum">入库 ${qtyText(it.inQty, it.unit)} − 出库 ${qtyText(it.outQty, it.unit)}${it.fixes.length ? " ± 盘点" : ""} = <b>${qtyText(it.qty, it.unit)}</b> ${esc(it.unit)}</span></div>
    ${body}</div>`;
}

/** 这一类、这个季节、搜到的 */
function stockShown() {
  const st = state.stock;
  const kw = st.kw.trim().toLowerCase();
  const all = st.items.filter((it) => it.kind === st.kind && (!st.season || it.contractId === st.season)
    && (!kw || [it.name, it.color, it.supplier, it.poNo, it.contractNo].some((v) => String(v || "").toLowerCase().includes(kw))));
  return { all, shown: all.filter((it) => st.showZero || !stockZero(it)) };
}

function stockListHtml() {
  const st = state.stock;
  const { all, shown } = stockShown();
  const zeros = all.filter(stockZero).length;
  const fabric = st.kind === "fabric";
  const rows = shown.map((it, n) => {
    const i = st.items.indexOf(it);
    const open = st.open === it.key;
    // 同名同色（不同单子）排在一起，换一种料加一道分隔
    const prev = shown[n - 1];
    const first = !prev || prev.name !== it.name || prev.color !== it.color || prev.unit !== it.unit;
    return `<tr class="stk-row${open ? " open" : ""}${first && n ? " stk-first" : ""}" onclick="A.stockOpen(${i})" aria-expanded="${open}">
        <td>${esc(it.contractNo)}</td><td><b>${esc(it.poNo)}</b></td>
        <td><div class="stk-name">${esc(it.name || "（没填名称）")}</div></td>
        <td>${esc(it.color || "—")}</td><td class="muted">${esc(it.supplier || "—")}</td>
        <td class="r stk-qty">${stockQtyHtml(it.qty, it.unit)}${it.unchecked ? `<span class="tag warn ck-tag" title="有照单带入、还没核对的入库或出库">未校正</span>` : ""}</td>
        <td class="r">${it.amount === null ? "—" : money(it.amount)}</td>
        <td class="r stk-acts"><button type="button" class="act-btn ghost" aria-expanded="${open}" onclick="event.stopPropagation();A.stockOpen(${i})">明细</button>
          <button type="button" class="act-btn" onclick="event.stopPropagation();A.stockFix(${i})">盘点</button></td></tr>
      ${open ? `<tr class="stk-detail"><td colspan="8">${stockDetailHtml(it)}</td></tr>` : ""}`;
  }).join("");
  const more = zeros || st.showZero
    ? `<div class="btn-row"><button type="button" class="btn ghost mini" onclick="A.stockZero()">${st.showZero ? "不看库存为 0 的" : `显示库存为 0 的（${zeros}）`}</button></div>` : "";
  if (!shown.length) return `<div class="card">${emptyHtml(st.kw.trim() ? "没找到" : `${ERP_CALC.KINDS[st.kind]}没有库存`, "stock")}${more}</div>`;
  const total = shown.reduce((t, it) => t + (it.amount || 0), 0);
  return `<div class="card"><div class="tbl-wrap"><table class="tbl stk-tbl">
      <thead><tr><th>季节</th><th>合同号</th><th>${fabric ? "面料描述" : "名称"}</th><th>颜色</th><th>供应商</th><th class="r">库存</th><th class="r">金额</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="6" class="stk-total-k">合计</td><td class="r"><b>${money(total)}</b></td><td></td></tr></tfoot></table></div>${more}</div>`;
}

/** 季节切换：默认全部；只列有库存的季节 */
function seasonSegHtml(seasons, cur, handler) {
  const btn = (id, label) => `<button type="button" role="tab" class="${cur === id ? "on" : ""}" aria-selected="${cur === id}" onclick="${handler}('${id}')">${esc(label)}</button>`;
  return `<span class="seg" role="tablist" aria-label="季节">${btn("", "全部")}${seasons.map(([id, no]) => btn(id, no)).join("")}</span>`;
}
/** 列表里出现过的季节 [id, 季节]，新的在前 */
function seasonsOf(list) {
  const map = new Map();
  for (const x of list) if (x.contractId && !map.has(x.contractId)) map.set(x.contractId, x.contractNo);
  return [...map.entries()].sort((a, b) => String(b[1]).localeCompare(String(a[1]), "zh-CN", { numeric: true }));
}

function vStock() {
  const st = state.stock;
  if (!st) return skeletonHtml(4);
  const count = (k) => st.items.filter((it) => it.kind === k && !stockZero(it) && (!st.season || it.contractId === st.season)).length;
  const tabs = STOCK_KINDS.map((k) => `<button type="button" role="tab" class="${st.kind === k ? "on" : ""}" aria-selected="${st.kind === k}"
    onclick="A.stockKind('${k}')">${ERP_CALC.KINDS[k]}${count(k) ? `<span class="seg-n">${count(k)}</span>` : ""}</button>`).join("");
  return `<div class="stk-bar"><span class="seg" role="tablist" aria-label="物料类别">${tabs}</span>
      ${seasonSegHtml(seasonsOf(st.items), st.season, "A.stockSeason")}
      ${searchbarHtml("stk-q", st.kw, "搜名称、颜色、供应商、合同号", "A.stockSearch")}</div>
    <div id="stk-list">${stockListHtml()}</div>`;
}

const paintStockList = () => { const box = $("stk-list"); if (box) box.innerHTML = stockListHtml(); };

Object.assign(A, {
  stockKind(k) { Object.assign(state.stock, { kind: k, open: null }); render(); },
  stockSeason(id) { Object.assign(state.stock, { season: id, open: null }); render(); },
  // 搜索只重画表格，输入框不换，光标和输入法不受影响
  stockSearch(v) {
    if (A._ime) return;
    state.stock.kw = v;
    paintStockList();
  },
  stockOpen(i) {
    const st = state.stock, key = st.items[i].key;
    st.open = st.open === key ? null : key;
    paintStockList();
  },
  stockTab(k) { state.stock.tab = k; paintStockList(); },
  stockZero() { state.stock.showZero = !state.stock.showZero; paintStockList(); },
  /** 出库明细里点货号：直接打开那个货号的「出库与成本」 */
  stockGo(styleId) {
    seStepHint = "cost";
    go("style", styleId);
  },
  /** 盘点：填实际数，在现在的库存上记一笔改前 → 改后 */
  stockFix(i) {
    const it = state.stock.items[i];
    modal({
      title: `盘点 ${it.poNo} ${[it.name, it.color].filter(Boolean).join(" ")}`,
      html: mField("sf-qty", `实际数量（${it.unit || "单位没填"}，欠的填负数）`, qtyVal(it.qty, it.unit), `inputmode="decimal"`),
      okText: "保存",
      onOk: async () => {
        const r = await api("POST", "/stock/fixes", { key: it.key, qty: val("sf-qty") });
        state.stock.items = r.items;
        render();
        toast("已盘点");
      },
    });
  },
});
