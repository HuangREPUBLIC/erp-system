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
// 手机、平板主要是查看：这几页打开只看（输入框换成字，加减、删除的按钮不出现），点右上角「修改」才能改，换一页又回到只看；电脑上一直能改
const EDIT_VIEWS = new Set(["contract", "style", "po", "receipt", "outslip", "stock", "colors", "fabrics", "trims", "factories"]);
let mEditing = false;
const reading = () => !isDesk() && !mEditing && EDIT_VIEWS.has(route.v);
/** 只看：输入框换成字。没填、灰字是算出来的数的写那个数，别的空着写「—」；筛选条照旧能用 */
function roPaint(root) {
  root.querySelectorAll("input.in,select.in,textarea.in").forEach((el) => {
    if (el.closest(".filters")) return;
    const s = document.createElement("span");
    const calc = el.dataset.pv || el.dataset.ph ? el.placeholder.replace(/^默认 /, "") : "";
    const v = (el.tagName === "SELECT" ? el.selectedOptions[0] && el.selectedOptions[0].text : el.value) || calc;
    s.className = v ? "ro-v" : "ro-v nil";
    s.textContent = v ? (el.classList.contains("mc-fee") ? "附加费用 " : "") + v : "—"; // 物料每色一行没有表头，费用不写会当成单价
    el.replaceWith(s);
  });
}

// 电脑端字体大小（右上角账号菜单里调）：整页按比例缩放，跟浏览器 Ctrl 加号一样（CSS zoom），所有页面一起变、排版不挤；
// 每台电脑记自己的（屏幕不一样）；手机上不缩。量位置的地方（下拉列表、看图拖动）用 rectScale() 换算
const ZOOMS = [["小", 0.9], ["标准", 1], ["大", 1.1], ["特大", 1.25]];
const ZOOM_KEY = "erp_zoom";
function savedZoom() {
  let z = 1;
  try { z = Number(localStorage.getItem(ZOOM_KEY)) || 1; } catch (e) { }
  return ZOOMS.some(([, v]) => v === z) ? z : 1;
}
/** 超过 2000 宽的大屏整页等比例放大，排版跟 2000 宽时一样；带鱼屏只是宽、不高，照高度放大（不然字太大、一屏看不了几行），多出来的宽度左右并排用。
 *  再乘上账号菜单里选的字体大小 */
const screenZoom = () => Math.min(1.75, Math.max(1, Math.round(Math.min(window.innerWidth / 2000, screen.height / 1100) * 20) / 20));
/** 带鱼屏：采购合同、入库、出库的单子左边是这季的列表、右边是点开的那张；货号页左边一直看得到款式图 */
// 看的是屏幕的形状，不是窗口的：普通 2K 屏去掉任务栏、网址栏，窗口也有 2:1
const WIDE = "(min-width: 2200px) and (min-device-aspect-ratio: 2/1)";
const isWide = () => isDesk() && matchMedia(WIDE).matches;
const SIDE_OF = { po: "pos", receipt: "inbound", outslip: "outbound" };
const side = { at: null, cid: null, shown: "", t: 0 };
/** 从列表页点进来、换了季节：左边滚到点开的那行（只滚一次，之后滚到哪照旧） */
function sideShow() {
  const l = $("split-l"), on = l && l.querySelector("tr.on"), key = `${SIDE_OF[route.v]}|${currentOrderId()}`;
  if (!on || side.shown === key) return;
  side.shown = key;
  l.scrollTop += (on.getBoundingClientRect().top - l.getBoundingClientRect().top) / rectScale(l) - l.clientHeight / 2;
}
/** 左边的列表：进一张单、在单里存了东西以后重新拿（出库页自己就带着整季的，不用拿） */
async function loadSide() {
  const at = route, v = SIDE_OF[at.v], cid = currentOrderId();
  if (!v || !cid || !isWide()) return;
  try {
    if (v === "inbound") {
      const r = await api("GET", `/receipts?contractId=${encodeURIComponent(cid)}`);
      if (route === at && currentOrderId() === cid) state.inbound = { cid, orders: r.orders };
    } else if (v === "pos") {
      const old = state.contract && state.contract.contract.id === cid ? state.contract : null; // 季节自己的那份有了就不再拿，省流量
      const [detail, po] = await Promise.all([old || api("GET", `/contracts/${cid}`), api("GET", `/contracts/${cid}/purchase-orders`)]);
      if (route === at && currentOrderId() === cid) state.contract = { ...detail, po };
    }
  } catch (e) { if (route === at) side.at = null; return; } // 左边拿不到不耽误右边，下次重画再拿
  const box = route === at && $("split-l"), f = document.activeElement;
  if (box && !box.contains(f)) { box.innerHTML = sideHtml(); sideShow(); } // 正在左边打字搜索：先不换
}
/** 存成功了什么（api.js 叫的）：停手一会儿再换左边，连着存只换一次 */
function sideSoon() { clearTimeout(side.t); side.t = setTimeout(loadSide, 800); }
const sideHtml = () => ({ pos: vPos, inbound: vInbound, outbound: vOutbound }[SIDE_OF[route.v]])(currentOrderId());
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
  // 平板横竖一转，手机版和电脑版互换：只看的字、输入框要重画
  const turn = () => { applyZoom(); if (me()) slipFormRender(); };
  // 电脑版一直能改：转成手机版时留在「修改」，填到一半的不丢；横过来之前就是只看、又没在填的，转回来还是只看
  let ro = null;
  const flip = () => {
    if (isDesk()) ro = mEditing ? null : route;
    else mEditing = ro !== route || filling();
    turn();
  };
  for (const [m, fn] of [[mq, flip], [matchMedia(WIDE), turn]]) if (m.addEventListener) m.addEventListener("change", fn); else if (m.addListener) m.addListener(fn);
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

/** 有没有正在填、还没保存的出库、退库、冲、附加费用 */
const filling = () => (route.v === "receipt" && state.rc && state.rc.back === "") || (route.v === "outslip" && state.out && !!state.out.draft)
  || [...document.querySelectorAll("main input[id^=of-],#rc-fee")].some((el) => el.value !== el.defaultValue);

Object.assign(A, {
  /** 手机右上角「修改 / 完成」：完成前先把没存的存上，存不上就留在修改 */
  mEdit() {
    return guard("m-edit", async () => {
      if (mEditing && ((route.v === "style" && !(await seFlush())) || (route.v === "po" && !(await poFlush())))) return toast("还有修改没保存上，先处理保存的问题");
      const bad = mEditing && document.querySelector("main .in.bad");
      if (bad) { bad.focus(); return toast("有一格填的不是数字"); }
      const fe = mEditing && route.v === "receipt" && $("rc-fee") && state.rc.feeEdit; // 附加费用打开着：先存上
      if (fe) { await A.rcFeeSave(state.rc.rows.findIndex((x) => x.key === fe.key), fe.k); if (state.rc.feeEdit) return; }
      // 正在填的出库、退库、冲：关掉输入框会丢，先保存或取消
      if (mEditing && filling()) return toast("先保存或取消正在填的单");
      mEditing = !mEditing;
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
    });
  },
  sbToggleSeason(id, open) { sbSeasons[id] = open; slipFormRender(); },
  sbToggle(key) { sbOpen[key] = !sbOpen[key]; slipFormRender(); },
  toggleUserMenu() { userMenuOpen = !userMenuOpen; slipFormRender(); },
  /** 右上角「刷新」：正在填的那格先存上（最多等 3 秒存完），再查一下有没有新版本，整页重新打开（别人刚改的、新版本都看得到） */
  async refreshPage() {
    const a = document.activeElement;
    if (a && a.blur) a.blur();
    const busy = () => unsaved || [state.se, state.po].some((s) => s && (s.dirty || s.saving));
    for (let i = 0; i < 30 && busy(); i++) await new Promise((r) => setTimeout(r, 100));
    if (unsaved) return toast("还有没存完的，等一下再刷新");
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

let composing = null; // 输入法正在组字的那格
document.addEventListener("compositionstart", (e) => { composing = e.target; });
document.addEventListener("compositionend", () => { composing = null; swapSoon(); });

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
  // 正在左边列表里打字搜索，右边存完了重画：光标照旧；拼音打到一半先不画，打完再画
  const kw = document.activeElement && document.activeElement.closest("#split-l .f-kw"), kwSel = kw && selOf(kw);
  if (kw && composing === kw) { kw.addEventListener("compositionend", () => setTimeout(slipFormRender), { once: true }); return; }
  // 侧边栏跟着整页重画，不记下来就会滚回顶上
  const sbTop = (app.querySelector(".dsidebar") || {}).scrollTop, sideTop = ($("split-l") || {}).scrollTop;
  const body = (views[route.v] || vHome)(), split = SIDE_OF[route.v] && isWide() && currentOrderId();
  app.innerHTML = `
    ${sidebarHtml()}
    ${route.v === "home" ? `<div class="home-brand"><div class="co">${esc(COMPANY_NAME)}</div><div class="app">${esc(APP_NAME)}</div></div>` : ""}
    <header class="navbar"><div class="navbar-in">
      <div class="nav-slot">${backBtnHtml()}</div>
      <div class="nav-mid">${breadcrumbHtml()}<h1 class="nav-title">${esc(pageTitle())}${route.v === "style" && state.se && state.se.id === route.id && state.se.extra ? todoChipHtml() : ""}</h1></div>
      <div class="nav-slot right"><button type="button" class="dh-refresh" onclick="A.refreshPage()" title="刷新：看别人刚改的、换到最新版本" aria-label="刷新">${icon("refresh")}</button>${deskUserHtml()}${
        EDIT_VIEWS.has(route.v) ? `<button type="button" class="nav-btn nav-edit${mEditing ? " on" : ""}" onclick="A.mEdit()">${mEditing ? "完成" : "修改"}</button>` : ""}</div>
    </div></header>
    ${tabbarHtml()}
    <main class="page${reading() ? " ro" : ""}" data-view="${route.v}">${split
      ? `<div class="split"><aside id="split-l">${sideHtml()}</aside><div class="split-r">${body}</div></div>` : body}</main>`;
  // 电脑上整页的按钮（导出、导入）都放标题栏右边：每页在同一个地方，往下拉也看得到
  placeActs();
  for (const bar of app.querySelectorAll(".actionbar")) bar.hidden = !bar.querySelector(reading() ? "button:not(.ed)" : "button"); // 没按钮的底栏不占地方
  if (sideTop) $("split-l") && ($("split-l").scrollTop = sideTop);
  if (kw && $("split-l")) focusAt($("split-l").querySelector(".f-kw"), kwSel);
  if (split) sideShow(); else if (!SIDE_OF[route.v]) side.shown = "";
  if (split && (side.at !== route || side.cid !== split)) { side.at = route; side.cid = split; loadSide(); }
  if (sbTop) app.querySelector(".dsidebar").scrollTop = sbTop;
  // 货号页的计算数字统一由 paint() 填，画完页面补一次
  if (route.v === "style") paint();
  if (reading()) roPaint(app.querySelector("main"));
  syncOverlayHistory();
}

// 电脑上填格子：回车到下一格（表里是同一列的下一行，跟 Excel 一样，到底了再到下一格），↑ ↓ 在同一列上下走
document.addEventListener("keydown", (e) => {
  const el = e.target, down = e.key === "Enter" || e.key === "ArrowDown";
  if ((!down && e.key !== "ArrowUp") || e.isComposing || e.keyCode === 229 || e.defaultPrevented || !isDesk() || modalState
    || !el.matches || !el.matches("main input.in:not([type=date])") || el.closest(".filters")) return;
  const table = el.closest("table"), arrow = e.key !== "Enter";
  if (arrow && (!table || el.dataset.dl)) return;
  const all = [...document.querySelectorAll("main input.in:not([type=date])")].filter((x) => x.offsetParent && !x.closest(".filters")), i = all.indexOf(el);
  const x0 = el.getBoundingClientRect().left, col = (x) => x.closest("table") === table && Math.abs(x.getBoundingClientRect().left - x0) < 4;
  const next = (table && (down ? all.slice(i + 1).find(col) : all.slice(0, i).reverse().find(col))) || (arrow ? null : all[i + 1]);
  if (!next) return;
  e.preventDefault();
  next.focus();
  next.select();
});

function placeActs() {
  const acts = isDesk() && [...document.querySelectorAll(".page-acts")].find((x) => !x.closest("#split-l"));
  if (!acts) return;
  document.querySelector(".nav-slot.right").prepend(acts);
  if (document.querySelector(".nav-mid").clientWidth < 160) (document.querySelector(".split-r") || document.querySelector("main")).prepend(acts); // 窄屏大字：标题没地方了，放回页面里
}
/** 列表比屏幕宽才左右滑；放得下的表头才能钉在标题栏下面（能滑的框里钉不住） */
function fitTables() {
  for (const w of document.querySelectorAll("main .tbl-wrap")) w.classList.toggle("fit", w.scrollWidth <= w.clientWidth);
}
window.addEventListener("resize", () => { placeActs(); fitTables(); });
// 局部重画的（点开一条物料、筛选）：只看时里面的输入框一样换成字；表再量一次宽
new MutationObserver(() => { const m = reading() && document.querySelector("main"); if (m) roPaint(m); fitTables(); }).observe($("app"), { childList: true, subtree: true });
