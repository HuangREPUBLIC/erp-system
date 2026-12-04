"use strict";
// 首页：「接着录」最近改过的货号 + 订单列表（搜索、新建、导入）。

LOADERS.home = async () => {
  // 刚从货号页出来、自动保存还没完成的话先等它，列表里的件数才是新的
  if (state.se && (state.se.dirty || state.se.saving)) await seFlush();
  const kw = state.home.kw;
  const [recent, list] = await Promise.all([
    api("GET", "/recent"),
    api("GET", "/contracts?q=" + encodeURIComponent(kw)),
    kw ? loadNav() : null,
    refreshLookups(),
  ]);
  state.home.recent = recent.styles;
  state.home.contracts = list.contracts;
  if (!kw) state.orders = list.contracts;
};

function recentHtml() {
  const list = state.home.recent;
  if (!list || !list.length) return "";
  return `<section class="group"><div class="group-title">接着录 · 最近改过的货号</div><div class="card">
    ${list.map((s) => `<div class="row-item tap recent-item" role="button" tabindex="0" onclick="go('style','${s.id}')">
      <span class="row-ic">${icon("style")}</span>
      <div class="row-main"><div class="row-label"><span class="num">${esc(s.artNo)}</span>
        <span class="muted">${esc(modelText(s))}</span></div>
        <div class="row-sub">${esc(s.contractNo)} · ${esc(s.updatedByName || "")} ${esc(fmtAgo(s.updatedAt))}改过</div></div>
      <span class="row-value"><b>${fmtInt(s.total)}</b> 件</span><span class="chev">›</span></div>`).join("")}
  </div></section>`;
}

function contractListHtml() {
  const list = state.home.contracts;
  if (list === null) return skeletonHtml(3).replace(/^<section class="group">|<\/section>$/g, "");
  if (!list.length) {
    return `<div class="card">${state.home.kw
      ? emptyHtml("没有找到相关订单", "search")
      : emptyHtml("还没有订单。新建一个，或者把老 Excel 导进来", "contract",
        `<div style="display:flex;gap:8px"><button class="btn" onclick="A.newContract()">新建订单</button>
         <button class="btn ghost" onclick="A.importStart()">导入 Excel</button></div>`)}</div>`;
  }
  return `<div class="card">${list.map((c) => `<div class="row-item tap" role="button" tabindex="0" onclick="go('contract','${c.id}')">
    <span class="row-ic">${icon("contract")}</span>
    <div class="row-main"><div class="row-label">${esc(c.contractNo)}</div>
      <div class="row-sub">${esc([c.customer, c.salesperson && `业务员 ${c.salesperson}`, `${c.styleCount} 个货号`].filter(Boolean).join(" · "))}</div></div>
    <span class="row-value">${esc([c.updatedByName, fmtAgo(c.updatedAt)].filter(Boolean).join(" · "))}</span><span class="chev">›</span></div>`).join("")}</div>`;
}

function vHome() {
  return `${recentHtml()}
    <section class="group">
      <div class="group-title">订单<span class="right">
        <button class="link-btn" onclick="A.importStart()">导入 Excel</button>
        <button class="link-btn" onclick="A.newContract()">＋ 新建订单</button></span></div>
      ${searchbarHtml("ct-q", state.home.kw, "搜季节、客户、货号、款式号", "A.homeSearch")}
      <div id="ct-list">${contractListHtml()}</div>
    </section>`;
}

Object.assign(A, {
  // 搜索只重画列表那一块，输入框不被换掉，光标和输入法都不受影响
  homeSearch(v) {
    if (A._ime) return;
    state.home.kw = v;
    clearTimeout(A._homeQ);
    A._homeQ = setTimeout(async () => {
      try {
        const r = await api("GET", "/contracts?q=" + encodeURIComponent(v));
        if (state.home.kw !== v) return;
        state.home.contracts = r.contracts;
        const box = $("ct-list"); if (box) box.innerHTML = contractListHtml();
      } catch (e) { toast((e && e.error) || "搜索失败"); }
    }, 250);
  },

  newContract() {
    if (!state.lookups) refreshLookups(); // 侧边栏在别的页也能点「新建订单」，客户、业务员的下拉要有
    modal({
      title: "新建订单",
      html: mField("nc-no", "季节（必填）", "", `placeholder="比如 FW2728"`)
        + mField("nc-customer", "客户", "", dlAttr("customer")) + mField("nc-sales", "业务员", "", dlAttr("salesperson")),
      okText: "新建",
      onOk: async () => {
        const r = await api("POST", "/contracts", { contractNo: val("nc-no"), customer: val("nc-customer"), salesperson: val("nc-sales") });
        go("contract", r.contract.id);
        return false;
      },
    });
  },
});
