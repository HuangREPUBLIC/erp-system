"use strict";
// 页面外框：标题栏、面包屑、手机底部 Tab、电脑左侧边栏和右上角账号菜单，以及 render() 把当前页面画出来。

const TITLES = {
  home: "首页", contract: "订单", style: "货号", po: "采购订单", packings: "包装管理", stock: "库存管理",
  inbound: "采购入库", receipt: "入库", outbound: "采购出库", mine: "我的", users: "员工管理",
};
const isDesk = () => !!(window.matchMedia && matchMedia("(min-width: 1024px)").matches);

// 电脑端字体大小（右上角账号菜单里调）：整页按比例缩放，跟浏览器 Ctrl 加号一样（CSS zoom），所有页面一起变、排版不挤；
// 每台电脑记自己的（屏幕不一样）；手机上不缩。量位置的地方（下拉列表、看图拖动）用 rectScale() 换算
const ZOOMS = [["小", 0.9], ["标准", 1], ["大", 1.1], ["特大", 1.25]];
const ZOOM_KEY = "erp_zoom";
function savedZoom() {
  let z = 1;
  try { z = Number(localStorage.getItem(ZOOM_KEY)) || 1; } catch (e) { }
  return ZOOMS.some(([, v]) => v === z) ? z : 1;
}
const uiZoom = () => (isDesk() ? savedZoom() : 1);
/** getBoundingClientRect、鼠标坐标比页面像素大几倍：Chrome 里等于 uiZoom()，Safari 已经折算回页面像素是 1。量一下，不猜浏览器 */
function rectScale(el) {
  const w = el && el.offsetWidth;
  return w ? Math.round((el.getBoundingClientRect().width / w) * 100) / 100 || 1 : uiZoom();
}
function applyZoom() {
  const z = uiZoom(), root = document.documentElement;
  root.style.zoom = z === 1 ? "" : String(z);
  root.style.setProperty("--zoom", String(z));
}
applyZoom();
if (window.matchMedia) {
  const mq = matchMedia("(min-width: 1024px)");
  if (mq.addEventListener) mq.addEventListener("change", applyZoom); else if (mq.addListener) mq.addListener(applyZoom);
}

function pageTitle() {
  if (route.v === "contract" && state.contract) return state.contract.contract.contractNo;
  if (route.v === "style" && state.se && state.se.doc) return state.se.doc.artNo || "货号";
  if (route.v === "po" && state.po && state.po.order) return `采购订单 ${state.po.order.poNo}`;
  if (route.v === "receipt" && state.rc && state.rc.order) return `入库 ${state.rc.order.poNo}`;
  if (route.v === "mine" && isDesk()) return "个人中心";
  return TITLES[route.v] || APP_NAME;
}

/** 当前页属于哪个订单（订单页、货号页、采购订单页），侧边栏据此点亮 */
function currentOrderId() {
  if (route.v === "contract") return route.id;
  if (route.v === "style") return state.se && state.se.id === route.id && state.se.doc ? state.se.doc.contractId : null;
  if (route.v === "po") return state.po && state.po.order ? state.po.order.contractId : null;
  if (route.v === "inbound" || route.v === "outbound") return route.id;
  if (route.v === "receipt") return state.rc && state.rc.order ? state.rc.order.contractId : null;
  return null;
}

/** 侧边栏「订单管理」下面直接列出全部订单（一年就两三个） */
async function loadNav() {
  try { state.orders = (await api("GET", "/contracts")).contracts; } catch (e) { /* 拿不到不耽误当前页，下次进页面再拿 */ }
}

function backBtnHtml() {
  const p = parentOf(route.v);
  if (!p) return "";
  const label = p.v === "contract" && state.contract ? "订单" : TITLES[p.v];
  return `<button class="nav-btn nav-back" onclick="A.navBack()" aria-label="返回${esc(label)}">
    <svg viewBox="0 0 12 20" aria-hidden="true"><path d="M10 2L2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>${esc(label)}</button>`;
}

// 电脑端标题上面一行小字：订单管理 › FW2728（只在订单下面的页显示，其余页侧边栏就是位置）
function breadcrumbHtml() {
  if (!["contract", "style", "po", "inbound", "outbound", "receipt"].includes(route.v)) return "";
  const cid = currentOrderId();
  const order = cid && (state.orders || []).find((o) => o.id === cid);
  const no = (order && order.contractNo)
    || (route.v === "style" && state.se && state.se.contract && state.se.contract.contractNo)
    || (route.v === "po" && state.po && state.po.contract && state.po.contract.contractNo) || "订单";
  const sep = `<span class="dbc-sep" aria-hidden="true">›</span>`;
  return `<nav class="dbreadcrumb" aria-label="当前位置"><span class="dbc-group">订单管理</span>${
    route.v !== "contract" && cid ? `${sep}<button class="dbc-link" onclick="go('contract','${cid}')">${esc(no)}</button>` : ""}${
    route.v === "receipt" && cid ? `${sep}<button class="dbc-link" onclick="go('inbound','${cid}')">采购入库</button>` : ""}</nav>`;
}

function tabbarHtml() {
  const tabs = [["home", "首页", "home"], ["stock", "库存", "stock"], ["mine", "我的", "mine"]];
  const active = route.v === "stock" ? "stock" : ["mine", "users", "packings"].includes(route.v) ? "mine" : "home";
  return `<nav class="tabbar">${tabs.map(([v, label, ic]) => `
    <button class="tab ${active === v ? "on" : ""}" onclick="go('${v}')" ${active === v ? `aria-current="page"` : ""}>
      ${icon(ic)}<span>${esc(label)}</span></button>`).join("")}</nav>`;
}

let sbOrdersOpen = true;
const sbSeasons = {}; // 侧边栏里各季节展没展开「采购入库 / 采购出库」（没点过的：所在的季节展开）
let userMenuOpen = false;

function sidebarHtml() {
  const v = route.v, cid = currentOrderId();
  const cur = (on) => (on ? ` aria-current="page"` : "");
  const leaf = (key, label, ic, on = v === key) => `<button class="dsb-item${on ? " on" : ""}" onclick="go('${key}')"${cur(on)}>
    <span class="dsb-ic">${icon(ic)}</span><span>${esc(label)}</span></button>`;
  const orders = (state.orders || []).slice().sort((a, b) => b.createdAt - a.createdAt);
  const kids = orders.map((o) => {
    const here = o.id === cid;
    const open = o.id in sbSeasons ? sbSeasons[o.id] : here;
    const sub = (key, label, on) => `<button class="dsb-item dsb-leaf ${key === "inbound" ? "c-in" : "c-out"}${on ? " on" : ""}" onclick="go('${key}','${o.id}')"${cur(on)}>${label}</button>`;
    return `<div class="dsb-season">
        <button class="dsb-item dsb-kid${here && ["contract", "style", "po"].includes(v) ? " on" : here ? " here" : ""}" onclick="go('contract','${o.id}')"${cur(here && v === "contract")}>
          <span class="dsb-kid-name">${esc(o.contractNo)}</span><span class="dsb-count" aria-label="${o.styleCount} 个货号">${o.styleCount}</span></button>
        <button class="dsb-tog${open ? " open" : ""}" onclick="A.sbToggleSeason('${o.id}',${!open})" aria-expanded="${open}" aria-label="${esc(o.contractNo)} 的采购入库、采购出库">${icon("chevron")}</button></div>
      ${open ? `<div class="dsb-sub2">${sub("inbound", "采购入库", here && (v === "inbound" || v === "receipt"))}${sub("outbound", "采购出库", here && v === "outbound")}</div>` : ""}`;
  }).join("");
  return `<nav class="dsidebar" aria-label="主导航">
    <div class="dsb-brand"><div class="dsb-logo">${APP_LOGO}</div>
      <div class="dsb-titles"><div class="dsb-name">${esc(APP_NAME)}</div><div class="dsb-co">${esc(COMPANY_NAME)}</div></div></div>
    <div class="dsb-nav">
      ${leaf("home", "首页", "home")}
      <button class="dsb-item dsb-par${sbOrdersOpen ? " open" : ""}${cid ? " has-on" : ""}" onclick="A.sbToggleOrders()" aria-expanded="${sbOrdersOpen}">
        <span class="dsb-ic">${icon("contract")}</span><span>订单管理</span><span class="dsb-chev">${icon("chevron")}</span></button>
      ${sbOrdersOpen ? `<div class="dsb-sub">${kids}
        <button class="dsb-item dsb-kid dsb-add" onclick="A.newContract()">${icon("plus")}<span>新建订单</span></button></div>` : ""}
      ${leaf("stock", "库存管理", "stock")}
      ${leaf("packings", "包装管理", "box")}
      ${isAdmin() ? leaf("users", "员工管理", "users") : ""}
    </div>
  </nav>`;
}

// 电脑端右上角：头像 + 名字，点开是个人中心、退出登录（手机上不显示，手机走底部「我的」）
function deskUserHtml() {
  const m = me();
  return `<button class="dh-user" onclick="A.toggleUserMenu()" aria-haspopup="menu" aria-expanded="${userMenuOpen}">
      <span class="avatar sm">${esc(shortName(m.name))}</span><span class="dh-uname">${esc(m.name)}</span>
      <span class="dh-chev${userMenuOpen ? " up" : ""}">${icon("chevron")}</span></button>
    ${userMenuOpen ? `<div class="dh-back" onclick="A.toggleUserMenu()"></div>
      <div class="dh-menu" role="menu">
        <div class="dh-who"><div class="dh-who-name">${esc(m.name)}</div><div class="dh-who-sub">${esc([m.phone, m.roleLabel].filter(Boolean).join(" · "))}</div></div>
        <div class="dh-zoom"><span id="dh-zoom-l">字体大小</span><span class="seg" role="group" aria-labelledby="dh-zoom-l">${ZOOMS.map(([label, v]) =>
          `<button type="button" class="${v === savedZoom() ? "on" : ""}" aria-pressed="${v === savedZoom()}" onclick="A.setZoom(${v})">${label}</button>`).join("")}</span></div>
        <button role="menuitem" onclick="A.toggleUserMenu();go('mine')">${icon("mine")}个人中心</button>
        <button role="menuitem" class="danger" onclick="A.toggleUserMenu();A.logout()">${icon("logout")}退出登录</button>
      </div>` : ""}`;
}

Object.assign(A, {
  sbToggleSeason(id, open) { sbSeasons[id] = open; render(); },
  sbToggleOrders() { sbOrdersOpen = !sbOrdersOpen; render(); },
  toggleUserMenu() { userMenuOpen = !userMenuOpen; render(); },
  setZoom(v) {
    try { localStorage.setItem(ZOOM_KEY, String(v)); } catch (e) { }
    applyZoom();
    render();
  },
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && userMenuOpen && !modalState) { userMenuOpen = false; render(); }
});

function render() {
  const app = $("app");
  if (showWelcome) { app.innerHTML = vWelcome(); return; }
  if (!me() && state.token && bootError) {
    app.innerHTML = `<div class="login-page"><div class="login-inner">${brandHtml()}
      ${emptyHtml(bootError + "，请检查网络", "refresh", `<button class="btn" onclick="location.reload()">重新连接</button>`)}</div></div>`;
    return;
  }
  if (!me()) { app.innerHTML = vLogin(); return; }
  const views = {
    home: vHome, contract: vContract, style: vStyle, po: vPurchaseOrder, packings: vPackings, stock: vStock,
    inbound: vInbound, receipt: vReceipt, outbound: vOutbound, mine: vMine, users: vUsers,
  };
  app.innerHTML = `
    ${sidebarHtml()}
    ${route.v === "home" ? `<div class="home-brand"><div class="co">${esc(COMPANY_NAME)}</div><div class="app">${esc(APP_NAME)}</div></div>` : ""}
    <header class="navbar"><div class="navbar-in">
      <div class="nav-slot">${backBtnHtml()}</div>
      <div class="nav-mid">${breadcrumbHtml()}<h1 class="nav-title">${esc(pageTitle())}${route.v === "style" && state.se && state.se.id === route.id && state.se.extra ? todoChipHtml() : ""}</h1></div>
      <div class="nav-slot right">${deskUserHtml()}</div>
    </div></header>
    ${tabbarHtml()}
    <main class="page" data-view="${route.v}">${(views[route.v] || vHome)()}</main>`;
  // 货号页的计算数字统一由 paint() 填，画完页面补一次
  if (route.v === "style") paint();
  syncOverlayHistory();
}
