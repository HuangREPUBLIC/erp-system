"use strict";
// 库存管理（余料进销存）：各货号「领料与成本」里填了领料数的物料，余欠（领料 − 用料）按物料（名称 + 颜色 + 单位）
// 把所有订单的加起来，正的是余料、负的是欠料。点一行看来自哪些货号、修正记录；盘点后点「修正」填实际数（欠的填负数）。

const STOCK_KINDS = ["fabric", "sewing", "packing", "print"];
const stockZero = (it) => Math.abs(it.qty) < 1e-6;

LOADERS.stock = async () => {
  const r = await api("GET", "/stock");
  state.stock = { kind: "fabric", kw: "", open: null, showZero: false, ...(state.stock || {}), items: r.items };
};

/** 余 28.715 / 欠 5 / 0，带单位 */
function stockQtyHtml(qty, unit) {
  if (Math.abs(qty) < 1e-6) return `<span class="stk-q">0</span> ${esc(unit)}`;
  return `<span class="stk-q ${qty > 0 ? "ok" : "bad"}">${qty > 0 ? "余" : "欠"} ${fmtNum(Math.abs(qty), 3)}</span> ${esc(unit)}`;
}

function stockDetailHtml(it) {
  const src = it.sources.map((s) => `<div class="stk-src">
      <span class="stk-src-who">${esc(s.contractNo)} · <button type="button" class="stk-link" onclick="A.stockGo('${s.styleId}')">${esc(s.artNo)}</button>
        · ${s.colorIdx ? `VAR.${s.colorIdx} ${esc(s.colorName)}` : esc(ERP_CALC.BASIS[s.basis])}${s.useMissing ? `<span class="est">单耗待填</span>` : ""}</span>
      <span class="stk-src-f">领料 ${fmtNum(s.picked, 3)} − 用料 ${fmtNum(s.useMat, 3)} = ${stockQtyHtml(s.surplus, "")}</span></div>`).join("");
  const fixes = it.fixes.map((f) => `<div class="stk-fix"><span>${esc(fmtAgo(f.at))} · ${esc(f.userName || "")}</span>
      <span>修正 ${fmtNum(f.before, 3)} → <b>${fmtNum(f.after, 3)}</b> ${esc(it.unit)}</span></div>`).join("");
  return `<div class="stk-detail-in">
    ${src ? `<div class="stk-sec">来源 · ${it.sources.length} 处，合计 ${stockQtyHtml(it.computed, it.unit)}</div>${src}` : ""}
    ${fixes ? `<div class="stk-sec">修正记录</div>${fixes}` : ""}</div>`;
}

function stockListHtml() {
  const st = state.stock;
  const kw = st.kw.trim().toLowerCase();
  const match = (it) => it.kind === st.kind && (!kw || [it.name, it.color, ...it.suppliers].some((v) => String(v || "").toLowerCase().includes(kw)));
  const all = st.items.filter(match);
  const shown = all.filter((it) => st.showZero || !stockZero(it));
  const zeros = all.length - all.filter((it) => !stockZero(it)).length;
  const rows = shown.map((it) => {
    const i = st.items.indexOf(it);
    const open = st.open === it.key;
    return `<tr class="stk-row${open ? " open" : ""}" onclick="A.stockOpen(${i})" aria-expanded="${open}">
        <td><div class="stk-name">${esc(it.name || "（没填名称）")}${it.sources.some((s) => s.useMissing) ? `<span class="est">单耗待填</span>` : ""}</div>
          <div class="stk-sub">${it.sources.length} 处${it.fixes.length ? ` · 修正过 ${it.fixes.length} 次` : ""}</div></td>
        <td>${esc(it.color || "—")}</td><td class="muted">${esc(it.suppliers.join("、") || "—")}</td>
        <td class="r stk-qty">${stockQtyHtml(it.qty, it.unit)}</td>
        <td class="r"><button type="button" class="act-btn" onclick="event.stopPropagation();A.stockFix(${i})">${icon("edit")}修正</button></td></tr>
      ${open ? `<tr class="stk-detail"><td colspan="5">${stockDetailHtml(it)}</td></tr>` : ""}`;
  }).join("");
  const more = zeros || st.showZero
    ? `<div class="btn-row"><button type="button" class="btn ghost mini" onclick="A.stockZero()">${st.showZero ? "不看结余为 0 的" : `显示结余为 0 的（${zeros}）`}</button></div>` : "";
  if (!shown.length) return `<div class="card">${emptyHtml(kw ? "没找到" : `${ERP_CALC.KINDS[st.kind]}没有余料或欠料`, "stock")}${more}</div>`;
  return `<div class="card"><div class="tbl-wrap"><table class="tbl stk-tbl">
      <thead><tr><th>物料</th><th>颜色</th><th>供应商</th><th class="r">结余</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>${more}</div>`;
}

function vStock() {
  const st = state.stock;
  if (!st) return skeletonHtml(4);
  const count = (k) => st.items.filter((it) => it.kind === k && !stockZero(it)).length;
  const tabs = STOCK_KINDS.map((k) => `<button type="button" role="tab" class="${st.kind === k ? "on" : ""}" aria-selected="${st.kind === k}"
    onclick="A.stockKind('${k}')">${ERP_CALC.KINDS[k]}${count(k) ? `<span class="seg-n">${count(k)}</span>` : ""}</button>`).join("");
  return `<div class="stk-bar"><span class="seg" role="tablist" aria-label="物料类别">${tabs}</span>
      ${searchbarHtml("stk-q", st.kw, "搜物料名称、颜色、供应商", "A.stockSearch")}</div>
    <div id="stk-list">${stockListHtml()}</div>`;
}

const paintStockList = () => { const box = $("stk-list"); if (box) box.innerHTML = stockListHtml(); };

Object.assign(A, {
  stockKind(k) { Object.assign(state.stock, { kind: k, open: null }); render(); },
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
  stockZero() { state.stock.showZero = !state.stock.showZero; paintStockList(); },
  /** 来源里点货号：直接打开那个货号的「领料与成本」 */
  stockGo(styleId) {
    seStepHint = "cost";
    go("style", styleId);
  },
  /** 盘点后改成实际数：在现在的结余上记一笔改前 → 改后 */
  stockFix(i) {
    const it = state.stock.items[i];
    modal({
      title: `修正 ${[it.name, it.color].filter(Boolean).join(" ")}`,
      html: mField("sf-qty", `实际数量（${it.unit || "单位没填"}，欠的填负数）`, String(+it.qty.toFixed(3)), `inputmode="decimal"`),
      okText: "保存",
      onOk: async () => {
        const r = await api("POST", "/stock/fixes", { key: it.key, qty: val("sf-qty") });
        state.stock.items = r.items;
        render();
        toast("已修正");
      },
    });
  },
});
