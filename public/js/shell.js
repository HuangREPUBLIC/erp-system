"use strict";
// 页面外框：标题栏、面包屑、手机底部 Tab、电脑左侧边栏和右上角账号菜单，以及 render() 把当前页面画出来。

const TITLES = {
  home: "首页", contract: "订单信息", style: "货号", pos: "采购合同", po: "采购合同", packings: "包装管理", stock: "库存管理",
  inbound: "采购入库", receipt: "入库", outbound: "采购出库", outslip: "出库", mine: "我的", users: "员工管理",
  colors: "颜色管理", fabrics: "面料管理", trims: "辅料管理", factories: "工厂管理",
};
// 每个季节（一本账）下面的五页；货号页算订单信息，一张采购合同算采购合同，一张单的入库算采购入库
const SEASON_PAGES = [["contract", "订单信息"], ["pos", "采购合同"], ["inbound", "采购入库"], ["outbound", "采购出库"], ["stock", "库存管理"]];
const SEASON_PAGE_OF = { contract: "contract", style: "contract", pos: "pos", po: "pos", inbound: "inbound", receipt: "inbound", outbound: "outbound", outslip: "outbound", stock: "stock" };
// 基础信息（基础数据库）：[页, 名称]，员工管理只有管理员看得到
const BASE_PAGES = [["packings", "包装管理"], ["users", "员工管理"], ["colors", "颜色管理"], ["fabrics", "面料管理"], ["trims", "辅料管理"], ["factories", "工厂管理"]];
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
/** 超过 2000 宽的大屏（带鱼屏）整页等比例放大，排版跟 2000 宽时一样；再乘上账号菜单里选的字体大小 */
const screenZoom = () => Math.min(1.75, Math.max(1, Math.round((window.innerWidth / 2000) * 20) / 20));
const uiZoom = () => (isDesk() ? Math.round(savedZoom() * screenZoom() * 100) / 100 : 1);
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
window.addEventListener("resize", () => { if (Math.abs((Number(document.documentElement.style.getPropertyValue("--zoom")) || 1) - uiZoom()) > 0.001) applyZoom(); });
if (window.matchMedia) {
  const mq = matchMedia("(min-width: 1024px)");
  if (mq.addEventListener) mq.addEventListener("change", applyZoom); else if (mq.addListener) mq.addListener(applyZoom);
}

function pageTitle() {
  if (route.v === "style" && state.se && state.se.doc) return state.se.doc.artNo || "货号";
  if (route.v === "po" && state.po && state.po.order) return poDocNo(state.po.order, state.po.contract);
  if (route.v === "receipt" && state.rc && state.rc.order) return `入库 ${state.rc.order.poNo}`;
  if (route.v === "outslip" && state.out && state.out.slips) { const g = outCurGroup(); if (g) return `出库 ${g.slips[0][0].poNo || ""}`.trim(); }
  if (route.v === "mine" && isDesk()) return "个人中心";
  if (route.v === "stock" && !route.id) return "库存汇总";
  return TITLES[route.v] || APP_NAME;
}

/** 当前页属于哪个季节（订单信息、货号、采购合同、入库、出库、库存），侧边栏据此点亮 */
function currentOrderId() {
  if (["contract", "pos", "inbound", "outbound", "stock"].includes(route.v)) return route.id;
  if (route.v === "style") return state.se && state.se.id === route.id && state.se.doc ? state.se.doc.contractId : null;
  if (route.v === "po") return state.po && state.po.order ? state.po.order.contractId : null;
  if (route.v === "receipt") return state.rc && state.rc.order ? state.rc.order.contractId : null;
  if (route.v === "outslip") return outRoute().cid;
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

// 电脑端标题上面一行小字：订单管理 › FW2728（› 采购合同，在一张单里时）；基础信息几页是「基础信息」
function breadcrumbHtml() {
  const v = route.v, sep = `<span class="dbc-sep" aria-hidden="true">›</span>`;
  if (BASE_PAGES.some(([k]) => k === v)) return `<nav class="dbreadcrumb" aria-label="当前位置"><span class="dbc-group">基础信息</span></nav>`;
  const cid = currentOrderId();
  if (!SEASON_PAGE_OF[v] || !cid) return "";
  const order = (state.orders || []).find((o) => o.id === cid);
  const no = (order && order.contractNo)
    || (v === "style" && state.se && state.se.contract && state.se.contract.contractNo)
    || (v === "po" && state.po && state.po.contract && state.po.contract.contractNo) || "订单";
  const sec = SEASON_PAGE_OF[v], detail = sec !== v; // 货号、一张采购合同、一张单的入库：再带上它属于的那页
  const label = SEASON_PAGES.find(([k]) => k === sec)[1];
  return `<nav class="dbreadcrumb" aria-label="当前位置"><span class="dbc-group">订单管理</span>${sep}${
    v === "contract" ? `<span class="dbc-group">${esc(no)}</span>` : `<button class="dbc-link" onclick="go('contract','${cid}')">${esc(no)}</button>`}${
    detail ? `${sep}<button class="dbc-link" onclick="go('${sec}','${cid}')">${label}</button>` : ""}</nav>`;
}

function tabbarHtml() {
  const tabs = [["home", "首页", "home"], ["stock", "库存", "stock"], ["mine", "我的", "mine"]];
  const active = route.v === "stock" && !route.id ? "stock" : route.v === "mine" || BASE_PAGES.some(([k]) => k === route.v) ? "mine" : "home";
  return `<nav class="tabbar">${tabs.map(([v, label, ic]) => `
    <button class="tab ${active === v ? "on" : ""}" onclick="go('${v}')" ${active === v ? `aria-current="page"` : ""}>
      ${icon(ic)}<span>${esc(label)}</span></button>`).join("")}</nav>`;
}

const sbOpen = { orders: true, base: true }; // 侧边栏两大块展没展开
const sbSeasons = {}; // 各季节展没展开（没点过的：所在的季节展开）
let userMenuOpen = false;

// 侧边栏：首页；订单管理 → 各季节 → 五页（每季一本账）；库存汇总（所有季节一张表）；基础信息 → 包装、员工、颜色、面料、辅料、工厂。有下级的一级只管展开收起
function sidebarHtml() {
  const v = route.v, cid = currentOrderId(), sec = cid && SEASON_PAGE_OF[v];
  const cur = (on) => (on ? ` aria-current="page"` : "");
  const top = (key, label, on) => `<button class="dsb-item${on ? " on" : ""}" onclick="go('${key}')"${cur(on)}><span class="dsb-ic">${icon(key)}</span><span>${label}</span></button>`;
  const group = (key, label, ic, hasOn, body) => `<button class="dsb-item dsb-par${sbOpen[key] ? " open" : ""}${hasOn ? " has-on" : ""}"
      onclick="A.sbToggle('${key}')" aria-expanded="${sbOpen[key]}"><span class="dsb-ic">${icon(ic)}</span><span>${label}</span><span class="dsb-chev">${icon("chevron")}</span></button>
    ${sbOpen[key] ? `<div class="dsb-sub">${body}</div>` : ""}`;
  const orders = (state.orders || []).slice().sort((a, b) => b.createdAt - a.createdAt);
  const seasons = orders.map((o) => {
    const here = o.id === cid;
    const open = o.id in sbSeasons ? sbSeasons[o.id] : here;
    const pages = SEASON_PAGES.map(([key, label]) => {
      const on = here && sec === key;
      return `<button class="dsb-item dsb-leaf${on ? " on" : ""}" onclick="go('${key}','${o.id}')"${cur(on && v === key)}>${label}</button>`;
    }).join("");
    return `<button class="dsb-item dsb-kid dsb-season${here ? " here" : ""}${open ? " open" : ""}" onclick="A.sbToggleSeason('${o.id}',${!open})" aria-expanded="${open}">
        <span class="dsb-kid-name">${esc(o.contractNo)}</span><span class="dsb-count" aria-label="${o.styleCount} 个货号">${o.styleCount}</span>
        <span class="dsb-chev">${icon("chevron")}</span></button>
      ${open ? `<div class="dsb-sub2">${pages}</div>` : ""}`;
  }).join("");
  const base = BASE_PAGES.filter(([key]) => key !== "users" || isAdmin()).map(([key, label]) =>
    `<button class="dsb-item dsb-kid${v === key ? " on" : ""}" onclick="go('${key}')"${cur(v === key)}>${label}</button>`).join("");
  return `<nav class="dsidebar" aria-label="主导航">
    <div class="dsb-brand"><div class="dsb-logo">${APP_LOGO}</div>
      <div class="dsb-titles"><div class="dsb-name">${esc(APP_NAME)}</div><div class="dsb-co">${esc(COMPANY_NAME)}</div></div></div>
    <div class="dsb-nav">
      ${top("home", "首页", v === "home")}
      ${group("orders", "订单管理", "contract", !!cid, `<button class="dsb-item dsb-kid dsb-add" onclick="A.newContract()">${icon("plus")}<span>新建订单</span></button>
        ${seasons}`)}
      ${top("stock", "库存汇总", v === "stock" && !route.id)}
      ${group("base", "基础信息", "base", BASE_PAGES.some(([k]) => k === v), base)}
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
        ${isStandalone() || /Electron\//.test(navigator.userAgent) ? "" : `<button role="menuitem" onclick="A.toggleUserMenu();location.href='/download/ERP-Setup.exe'">${icon("desktop")}安装到电脑</button>`}
        <button role="menuitem" class="danger" onclick="A.toggleUserMenu();A.logout()">${icon("logout")}退出登录</button>
      </div>` : ""}`;
}

Object.assign(A, {
  sbToggleSeason(id, open) { sbSeasons[id] = open; slipFormRender(); },
  sbToggle(key) { sbOpen[key] = !sbOpen[key]; slipFormRender(); },
  toggleUserMenu() { userMenuOpen = !userMenuOpen; slipFormRender(); },
  /** 右上角「刷新」：正在填的那格先存上（最多等 3 秒存完），再查一下有没有新版本，整页重新打开（别人刚改的、新版本都看得到） */
  async refreshPage() {
    const a = document.activeElement;
    if (a && a.blur) a.blur();
    const busy = () => [state.se, state.po, state.rc].some((s) => s && (s.dirty || s.saving));
    for (let i = 0; i < 30 && busy(); i++) await new Promise((r) => setTimeout(r, 100));
    try {
      const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
      if (reg) await reg.update();
    } catch (e) { /* 没网也照样刷新 */ }
    location.reload();
  },
  setZoom(v) {
    try { localStorage.setItem(ZOOM_KEY, String(v)); } catch (e) { }
    applyZoom();
    slipFormRender();
  },
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && userMenuOpen && !modalState) { userMenuOpen = false; slipFormRender(); }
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
    home: vHome, contract: vContract, style: vStyle, pos: vPos, po: vPurchaseOrder, packings: vPackings, stock: vStock,
    inbound: vInbound, receipt: vReceipt, outbound: vOutbound, outslip: vOutslip, mine: vMine, users: vUsers,
    colors: vColors, fabrics: vFabrics, trims: vTrims, factories: vFactories,
  };
  // 侧边栏跟着整页重画，不记下来就会滚回顶上
  const sbTop = (app.querySelector(".dsidebar") || {}).scrollTop;
  app.innerHTML = `
    ${sidebarHtml()}
    ${route.v === "home" ? `<div class="home-brand"><div class="co">${esc(COMPANY_NAME)}</div><div class="app">${esc(APP_NAME)}</div></div>` : ""}
    <header class="navbar"><div class="navbar-in">
      <div class="nav-slot">${backBtnHtml()}</div>
      <div class="nav-mid">${breadcrumbHtml()}<h1 class="nav-title">${esc(pageTitle())}${route.v === "style" && state.se && state.se.id === route.id && state.se.extra ? todoChipHtml() : ""}</h1></div>
      <div class="nav-slot right"><button type="button" class="dh-refresh" onclick="A.refreshPage()" title="刷新：看别人刚改的、换到最新版本" aria-label="刷新">${icon("refresh")}</button>${deskUserHtml()}</div>
    </div></header>
    ${tabbarHtml()}
    <main class="page" data-view="${route.v}">${(views[route.v] || vHome)()}</main>`;
  if (sbTop) app.querySelector(".dsidebar").scrollTop = sbTop;
  // 货号页的计算数字统一由 paint() 填，画完页面补一次
  if (route.v === "style") paint();
  syncOverlayHistory();
}
