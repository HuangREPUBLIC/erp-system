"use strict";
// 页面外框：标题栏、面包屑、手机底部 Tab、电脑左侧边栏，以及 render() 把当前页面画出来。

const TITLES = { home: "首页", contract: "合同", style: "货号", po: "采购合同", mine: "我的", users: "员工管理" };

function pageTitle() {
  if (route.v === "contract" && state.contract) return state.contract.contract.contractNo;
  if (route.v === "style" && state.se && state.se.doc) return state.se.doc.artNo || "货号";
  if (route.v === "po" && state.po && state.po.order) return `采购合同 ${state.po.order.poNo}`;
  return TITLES[route.v] || APP_NAME;
}

function backBtnHtml() {
  const p = parentOf(route.v);
  if (!p) return "";
  const label = p.v === "contract" && state.contract ? "合同" : TITLES[p.v];
  return `<button class="nav-btn nav-back" onclick="A.navBack()" aria-label="返回${esc(label)}">
    <svg viewBox="0 0 12 20" aria-hidden="true"><path d="M10 2L2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>${esc(label)}</button>`;
}

// 电脑端面包屑：首页 › FW2728 › FA10130
function breadcrumbHtml() {
  const chain = [];
  let cur = parentOf(route.v);
  while (cur) {
    const label = cur.v === "contract"
      ? ((route.v === "po" && state.po && state.po.contract && state.po.contract.contractNo)
        || (state.se && state.se.contract && state.se.contract.contractNo) || (state.contract && state.contract.contract.contractNo) || "合同")
      : TITLES[cur.v];
    chain.unshift({ ...cur, label });
    cur = parentOf(cur.v);
  }
  if (!chain.length) return "";
  return `<nav class="dbreadcrumb" aria-label="当前位置">${chain.map((c) =>
    `<button class="dbc-link" onclick="go('${c.v}'${c.id ? `,'${c.id}'` : ""})">${esc(c.label)}</button><span class="dbc-sep">›</span>`).join("")
  }<span>${esc(pageTitle())}</span></nav>`;
}

function tabbarHtml() {
  const tabs = [["home", "首页", "home"], ["mine", "我的", "mine"]];
  const active = route.v === "mine" || route.v === "users" ? "mine" : "home";
  return `<nav class="tabbar">${tabs.map(([v, label, ic]) => `
    <button class="tab ${active === v ? "on" : ""}" onclick="go('${v}')" ${active === v ? `aria-current="page"` : ""}>
      ${icon(ic)}<span>${esc(label)}</span></button>`).join("")}</nav>`;
}

function sidebarHtml() {
  const m = me();
  const active = route.v === "users" ? "users" : route.v === "mine" ? "mine" : "home";
  const item = (v, label, ic) => `<button class="dsb-item${active === v ? " on" : ""}" onclick="go('${v}')">${icon(ic)}<span>${esc(label)}</span></button>`;
  return `<nav class="dsidebar" aria-label="主导航">
    <div class="dsb-brand"><div class="dsb-logo">${APP_LOGO}</div>
      <div><div class="dsb-name">${esc(APP_NAME)}</div><div class="dsb-co">${esc(COMPANY_NAME)}</div></div></div>
    <div class="dsb-nav">
      ${item("home", "合同与货号", "contract")}
      ${isAdmin() ? item("users", "员工管理", "users") : ""}
      ${item("mine", "我的", "mine")}
    </div>
    <div class="dsb-foot"><span class="avatar">${esc(shortName(m.name))}</span>
      <div><div class="dsb-foot-name">${esc(m.name)}</div><div class="dsb-foot-role">${esc(m.roleLabel)}</div></div></div>
  </nav>`;
}

function render() {
  const app = $("app");
  if (showWelcome) { app.innerHTML = vWelcome(); return; }
  if (!me() && state.token && bootError) {
    app.innerHTML = `<div class="login-page"><div class="login-inner">${brandHtml()}
      ${emptyHtml(bootError + "，请检查网络", "refresh", `<button class="btn" onclick="location.reload()">重新连接</button>`)}</div></div>`;
    return;
  }
  if (!me()) { app.innerHTML = vLogin(); return; }
  const views = { home: vHome, contract: vContract, style: vStyle, po: vPurchaseOrder, mine: vMine, users: vUsers };
  app.innerHTML = `
    ${sidebarHtml()}
    ${route.v === "home" ? `<div class="home-brand"><div class="co">${esc(COMPANY_NAME)}</div><div class="app">${esc(APP_NAME)}</div></div>` : ""}
    ${breadcrumbHtml()}
    <header class="navbar"><div class="navbar-in">
      <div class="nav-slot">${backBtnHtml()}</div>
      <h1 class="nav-title">${esc(pageTitle())}</h1>
      <div class="nav-slot right"></div>
    </div></header>
    ${tabbarHtml()}
    <main class="page" data-view="${route.v}">${(views[route.v] || vHome)()}</main>`;
  // 货号页的计算数字统一由 paint() 填，画完页面补一次
  if (route.v === "style") paint();
  syncOverlayHistory();
}
