"use strict";
// 通用界面控件：弹窗（窄屏从底部升起、可下拉关闭，宽屏居中）、搜索框、表单弹窗的小帮手。

const isNarrow = () => !!(window.matchMedia && matchMedia("(max-width: 640px)").matches);

/**
 * modal({ title, body, html, wide, okText, cancelText, danger, cancelOnly, onOk })
 * onOk 返回 false 表示不关（比如校验没过）；可以是 async。
 */
function modal(opts) { modalState = opts; renderModal(); }
/** 只换弹窗中间的内容，不整个重画（不重播动画，别处的焦点不丢） */
function modalRedraw(html) {
  modalState.html = html;
  const box = $("mask").querySelector(".m-html");
  if (box) box.innerHTML = html;
  if (document.activeElement === document.body) $("mask").querySelector(".modal").focus({ preventScroll: true }); // 点的按钮换掉了：键盘还留在弹窗里
}
let modalFrom = null; // 点哪个按钮、哪一行开的弹窗：关了焦点还给它
function renderModal() {
  const mask = $("mask"), app = $("app");
  if (!modalState) {
    if (mask.classList.contains("show") && !mask.classList.contains("closing")) {
      mask.classList.add("closing");
      app.inert = false;
      const back = modalFrom;
      modalFrom = null;
      if (back) refocus(back.el, back.key);
      clearTimeout(renderModal._t);
      renderModal._t = setTimeout(() => {
        if (!modalState) { mask.classList.remove("show", "closing"); mask.innerHTML = ""; }
      }, isNarrow() ? 200 : 150);
    }
    syncOverlayHistory();
    return;
  }
  clearTimeout(renderModal._t);
  const o = modalState, a = document.activeElement;
  // 输入框不还：带下拉的一得到焦点就弹出来
  if (!app.inert) modalFrom = app.contains(a) && a.matches("[onclick]") ? { el: a, key: clickKey(a) } : null;
  mask.classList.remove("closing");
  mask.innerHTML = `<div class="modal${o.wide ? " wide" : ""}${o.cls ? ` ${o.cls}` : ""}" role="dialog" aria-modal="true" aria-labelledby="m-title" tabindex="-1">
    <div class="m-grab" aria-hidden="true"></div>
    <div class="m-title" id="m-title">${esc(o.title)}</div>
    ${o.body ? `<div class="m-body">${esc(o.body)}</div>` : ""}
    ${o.html ? `<div class="m-html">${o.html}</div>` : ""}
    <div class="m-actions${o.extra ? " has-extra" : ""}">${o.extra ? `<div class="m-extra">${o.extra}</div>` : ""}
      <button class="btn ghost" onclick="A.modalCancel()">${esc(o.cancelText || (o.cancelOnly ? "关闭" : "取消"))}</button>
      ${o.cancelOnly ? "" : `<button class="btn ${o.danger ? "danger" : ""}" onclick="A.modalOk()">${o.okIcon ? icon(o.okIcon) : ""}${esc(o.okText || "确定")}</button>`}
    </div></div>`;
  // 点遮罩关闭；弹窗里有输入框时不这么做，免得手一滑把填了一半的内容丢了
  mask.onclick = (e) => {
    if (e.target === mask && !mask.querySelector(".modal input, .modal textarea, .modal select")) A.modalCancel();
  };
  mask.classList.add("show");
  // 焦点先进弹窗，后面的页面再锁住：Tab、读屏不会跑到后面去
  const typing = app.contains(a) && a.matches("input:not([type=checkbox]):not([type=file]),textarea");
  if (!typing) { mask.querySelector(".modal").focus({ preventScroll: true }); app.inert = true; }
  // 后台弹出来的（问要不要一起改单价、导入读好了），人还在打字：不抢，不然「12.5」断在「1」就存了；离开那格再锁
  else a.addEventListener("blur", () => {
    if (!modalState) return;
    app.inert = true;
    setTimeout(() => { if (modalState && document.activeElement === document.body) mask.querySelector(".modal").focus({ preventScroll: true }); });
  }, { once: true });
  const first = mask.querySelector(".modal input:not([type=checkbox]):not([type=file])");
  if (first && !typing && !isNarrow()) setTimeout(() => first.focus(), 60);
  // 弹窗里回车 = 确定（中文输入法组字时的回车不算，Safari 那一下只认得出 229）；data-own-enter 的输入框回车有自己的用处
  mask.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && e.target.matches("input:not([data-own-enter])")) A.modalOk();
  };
  attachSheetDrag(mask.querySelector(".modal"));
  syncOverlayHistory();
}

// 底部面板下拉关闭：只在把手和标题上按住才算拖面板，面板里的内容照常滚动
function attachSheetDrag(sheet) {
  if (!sheet || !isNarrow()) return;
  const mask = $("mask");
  let y0 = null, dy = 0, pid = null, v = 0, t = 0; // v = 松手前往下甩多快（像素 / 毫秒）
  const down = (e) => {
    if (e.pointerType === "mouse") return;
    y0 = e.clientY; dy = 0; pid = e.pointerId; v = 0; t = e.timeStamp;
    try { e.currentTarget.setPointerCapture(pid); } catch (x) { }
    sheet.classList.add("dragging");
  };
  const move = (e) => {
    if (y0 === null || e.pointerId !== pid) return;
    const to = Math.max(0, e.clientY - y0);
    v = (to - dy) / Math.max(1, e.timeStamp - t); t = e.timeStamp;
    dy = to;
    sheet.style.transform = `translate3d(0,${dy}px,0)`;
    mask.style.setProperty("--mask-a", String(Math.max(0, 1 - dy / (sheet.offsetHeight || 400))));
  };
  const up = (e) => {
    if (y0 === null || e.pointerId !== pid) return;
    y0 = null;
    sheet.classList.remove("dragging");
    mask.style.removeProperty("--mask-a");
    const filled = [...sheet.querySelectorAll("input,textarea")].some((i) => i.value !== i.defaultValue); // 填了东西的要拖过三成才关
    const flick = !filled && e.type === "pointerup" && dy > 24 && v > 0.5 && e.timeStamp - t < 80; // 停住了再松手不算甩
    if (flick || dy > sheet.offsetHeight * 0.3) { sheet.style.transform = "translate3d(0,110%,0)"; A.modalCancel(); }
    else sheet.style.transform = "";
  };
  sheet.querySelectorAll(".m-grab, .m-title").forEach((h) => {
    h.addEventListener("pointerdown", down); h.addEventListener("pointermove", move);
    h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
  });
}

/* ---------- 点开收起的动效、键盘操作：整页重画会换掉点的那个按钮，按它点了做什么（onclick）找回来 ---------- */
const clickKey = (el) => [el.getAttribute("onclick").replace(/,(true|false)\)/, ")"), el.dataset.fold, el.dataset.q3].join("|");
const clickAgain = (el, key) => (el.isConnected ? el : [...document.querySelectorAll("#app [onclick]")].find((x) => clickKey(x) === key));
function refocus(el, key) {
  const to = clickAgain(el, key);
  if (to) to.focus({ preventScroll: true });
}
const togOf = (el) => (el.matches("[aria-expanded]") ? el : el.querySelector("[aria-expanded]"));
const chevOf = (tog) => tog.querySelector(".dsb-chev,.dh-chev,.po-sz-chev,.x-tog svg") || (tog.matches(".x-tog,.cost-tog,.q3-tog,.fold-btn") ? tog.querySelector("svg") : null);
/** 这个按钮、这一行点开的内容：表格里是下面跟着的几行，别处是挨着的下一块 */
function openedBy(tog) {
  if (tog.matches(".dh-user")) return [...document.querySelectorAll(".dh-menu")];
  const tr = tog.closest("tr"), rows = [];
  if (tr) {
    for (let n = tr.nextElementSibling; n && n.matches(".x-row,.stk-detail,.cost-item,.q3-inn,.q3-ship"); n = n.nextElementSibling) rows.push(n);
    return rows;
  }
  while (tog && !tog.nextElementSibling) tog = tog.parentElement;
  return tog ? [tog.nextElementSibling] : [];
}
const EASE = "cubic-bezier(0.23,1,0.32,1)"; // 同 styles.css 的 --ease-out
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
document.addEventListener("click", (e) => {
  const hit = e.target.closest && e.target.closest("#app [onclick]");
  if (!hit) return;
  const key = clickKey(hit), tog = togOf(hit), was = tog && tog.getAttribute("aria-expanded");
  const chev = tog && chevOf(tog), from = chev && getComputedStyle(chev).transform;
  const had = was === "true" || (tog && tog.closest("tr")) ? openedBy(tog).map((x) => x.className) : [];
  requestAnimationFrame(() => { // 重画完、还没显示出来
    const now = clickAgain(hit, key);
    if (!now) return;
    // 键盘按的：不播动效，焦点留在原来那个上
    if (!e.detail) { if (now !== hit && document.activeElement === document.body) now.focus({ preventScroll: true }); return; }
    const t = tog && togOf(now), on = t && t.getAttribute("aria-expanded");
    if (!t || on === was) return;
    const c = chevOf(t), opt = { duration: 160, easing: EASE };
    if (c && !calm()) c.animate([{ transform: from }, { transform: getComputedStyle(c).transform }], opt);
    if (on !== "true") return;
    for (const el of openedBy(t)) {
      if (had.includes(el.className)) continue; // 本来就开着的（同一行的「尺码」「明细」）
      const move = calm() || el.matches("tr") ? {} : { transform: t.matches(".dh-user") ? "scale(.97) translateY(-2px)" : "translateY(-4px)" };
      el.animate([{ opacity: 0, ...move }, { opacity: 1, ...(move.transform ? { transform: "none" } : {}) }], opt);
    }
  });
}, true);
document.addEventListener("keydown", (e) => {
  const el = e.target;
  if (e.repeat || e.defaultPrevented || !el.matches) return;
  // 能点的行、卡片：回车、空格 = 点一下（真按钮浏览器自己会）
  if ((e.key === "Enter" || e.key === " ") && el.matches("#app [role=button][onclick],#app tr[onclick]")) { e.preventDefault(); el.click(); return; }
  // 「/」到这页的搜索框
  if (e.code !== "Slash" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || overlayOpen() || el.matches("input,select,textarea")) return;
  const q = document.querySelector("main .f-kw,main .searchbar input");
  if (q) { e.preventDefault(); q.focus(); q.select(); }
});

/** 弹窗里的一个输入框：label + input */
function mField(id, label, value, attrs = "") {
  return `<label class="m-field"><span>${esc(label)}</span>
    <input class="in" id="${id}" value="${esc(value == null ? "" : value)}" autocomplete="off" ${attrs}></label>`;
}

/* ---------- 下拉提示（词库）与码型 ---------- */
// 录过的值（成分、颜色、物料名称、单位、供应商…）从 /api/lookups 来。输入框带 data-dl="词库名" 就有下拉：
// 点输入框列出全部存过的值，打字时按包含的字筛（浏览器自带的 datalist 只列跟已有文字匹配的，点开看不到全部）。
const dlAttr = (key) => `data-dl="${esc(key)}" autocomplete="off"`;

async function loadLookups() {
  state.lookups = await api("GET", "/lookups");
}
/** 进录入页时拉一次；拉不到不耽误录入（只是没下拉） */
const refreshLookups = () => loadLookups().catch(() => { if (!state.lookups) state.lookups = { sizeGroups: ERP_SIZES.SIZE_GROUPS, suggest: {} }; });

const dl = { el: null, box: null, items: [], all: false, armAt: 0 };
// 面料颜色分素色 / 印花：素色下拉 = color.fabric 里带 # 的（删、新打的都记在 color.fabric），印花下拉 = 本季节面料用过的不带 # 的（不进词库）
const dlSrc = (key) => (key === "color.solid" ? "color.fabric" : key);
/** 色组的中文颜色：颜色对照表里的中文，跟这一行意大利文对得上的排前面 */
function zhList(el) {
  const pairs = (state.lookups && state.lookups.colorPairs) || [];
  const it = el && state.se ? getPath(state.se.doc, el.dataset.p.replace(/Zh$/, "")) : "";
  return [...pairs.filter((p) => p.it === it), ...pairs.filter((p) => p.it !== it)].map((p) => p.zh);
}
const dlList = (key, el) => key === "colorZh" ? zhList(el) : key === "printColor" ? (state.se && state.se.printColors) || []
  : key === "color.solid" ? dlList("color.fabric").filter((v) => /[#＃]/.test(v))
  : (state.lookups && state.lookups.suggest && state.lookups.suggest[key]) || [];

function dlClose() {
  if (dl.box) dl.box.remove();
  dl.box = null; dl.el = null; dl.items = [];
}

/** 下拉里删一项：第一下这一行变红「再点删除」，再点一次才删。只是不在下拉里列出，货号、订单里填了的不动 */
function dlDelete(btn) {
  const row = btn.closest(".dl-opt");
  if (!row.classList.contains("arm")) {
    dlDisarm();
    row.classList.add("arm");
    btn.textContent = "再点删除";
    dl.armAt = Date.now();
    return;
  }
  // 双击不算确认：变红后隔一下再点才删（Windows 双击间隔默认 500ms）
  if (Date.now() - dl.armAt < 500) return;
  const key = dlSrc(dl.el.dataset.dl), v = dl.items[Number(btn.dataset.del)];
  const list = dlList(key), hidden = state.lookups.hidden || (state.lookups.hidden = {});
  const at = list.indexOf(v);
  if (at >= 0) list.splice(at, 1);
  if (key === "printColor") return dlOpen(dl.el, dl.all); // 没有词库，只是这次不列
  hidden[key] = (hidden[key] || []).concat(v);
  api("PUT", "/lookups/hidden", { key, value: v, hidden: true }).catch((e) => {
    if (!list.includes(v)) list.splice(Math.max(at, 0), 0, v);
    hidden[key] = hidden[key].filter((x) => x !== v);
    toast((e && e.error) || "没删掉，稍后再试");
  });
  dlOpen(dl.el, dl.all);
}
function dlDisarm() {
  if (!dl.box) return;
  dl.box.querySelectorAll(".dl-opt.arm").forEach((row) => {
    row.classList.remove("arm");
    row.querySelector(".dl-del").innerHTML = icon("close");
  });
}
function dlPlace() {
  if (!dl.box || !dl.el || !dl.el.isConnected) return dlClose();
  // 电脑上调了字体大小（整页缩放）时都换成页面像素再摆：量出来的位置除以 rectScale，窗口大小除以 uiZoom
  const s = rectScale(dl.el), z = uiZoom(), b = dl.el.getBoundingClientRect();
  const r = { left: b.left / s, top: b.top / s, bottom: b.bottom / s, width: b.width / s };
  const viewW = window.innerWidth / z, viewH = window.innerHeight / z;
  const below = viewH - r.bottom;
  dl.box.style.left = Math.max(8, Math.min(r.left, viewW - Math.max(r.width, 200) - 8)) + "px";
  dl.box.style.minWidth = r.width + "px";
  // 下面放不下（手机键盘弹出来时）就放到输入框上面
  if (below < 160 && r.top > below) { dl.box.style.top = ""; dl.box.style.bottom = (viewH - r.top + 4) + "px"; }
  else { dl.box.style.bottom = ""; dl.box.style.top = (r.bottom + 4) + "px"; }
}
/** all=true：不管框里写了什么都列全部（点输入框时）；否则按包含的字筛 */
function dlOpen(el, all) {
  const kw = all ? "" : el.value.trim().toLowerCase();
  const items = dlList(el.dataset.dl, el).filter((v) => !kw || v.toLowerCase().includes(kw));
  if (!items.length) return dlClose();
  if (dl.el !== el) dlClose();
  dl.el = el; dl.items = items; dl.all = all;
  if (!dl.box) {
    dl.box = document.createElement("div");
    dl.box.className = "dl-pop";
    dl.box.setAttribute("role", "listbox");
    // 按下就选，不让输入框先失焦
    dl.box.addEventListener("mousedown", (e) => e.preventDefault());
    dl.box.addEventListener("click", (e) => {
      const del = e.target.closest("[data-del]");
      // 删除按钮会换掉自己的内容，不往外传：外面会把它当成「点了下拉外面」而关掉下拉
      if (del && dl.el) { e.stopPropagation(); return dlDelete(del); }
      dlDisarm();
      const b = e.target.closest("[data-i]");
      if (!b || !dl.el) return;
      const target = dl.el;
      target.value = dl.items[Number(b.dataset.i)];
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      dlClose();
    });
    document.body.appendChild(dl.box);
  }
  const cur = el.value.trim(), del = el.dataset.dl !== "colorZh"; // 颜色对照表在基础信息里改，下拉里不删
  dl.box.innerHTML = items.map((v, i) => `<div class="dl-opt">
    <button type="button" role="option" data-i="${i}" class="${v === cur ? "on" : ""}">${esc(v)}</button>
    ${del ? `<button type="button" class="dl-del" data-del="${i}" aria-label="从下拉里删除 ${esc(v)}" title="从下拉里删除">${icon("close")}</button>` : ""}</div>`).join("");
  dlPlace();
}

document.addEventListener("click", (e) => {
  const el = e.target.closest && e.target.closest("input[data-dl]");
  if (el) dlOpen(el, true);
  else if (!(dl.box && dl.box.contains(e.target))) dlClose();
});
document.addEventListener("focusin", (e) => { if (e.target.matches && e.target.matches("input[data-dl]")) dlOpen(e.target, true); });
document.addEventListener("input", (e) => { if (e.target.matches && e.target.matches("input[data-dl]")) dlOpen(e.target, false); });
document.addEventListener("focusout", (e) => { if (e.target === dl.el) setTimeout(() => { if (document.activeElement !== dl.el) dlClose(); }, 150); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && dl.box) { dlClose(); e.stopPropagation(); } }, true);
window.addEventListener("scroll", () => dlPlace(), true);
window.addEventListener("resize", () => dlPlace());

// 刚打的新值马上进下拉，同一页后面再填就能选（下次打开页面时服务器那边也有了）
document.addEventListener("change", (e) => {
  const el = e.target, key = el && el.dataset && el.dataset.dl && dlSrc(el.dataset.dl), v = key && typeof el.value === "string" ? el.value.trim() : "";
  if (!v || key === "colorZh" || !state.lookups || !state.lookups.suggest) return;
  const list = key === "printColor" ? dlList(key) : state.lookups.suggest[key] || (state.lookups.suggest[key] = []);
  if (!list.includes(v)) list.unshift(v);
  // 从下拉里删过的值又被手打了一遍：让它回到下拉里
  const hidden = state.lookups.hidden && state.lookups.hidden[key];
  if (hidden && hidden.includes(v)) {
    state.lookups.hidden[key] = hidden.filter((x) => x !== v);
    api("PUT", "/lookups/hidden", { key, value: v, hidden: false }).catch(() => { });
  }
});

function searchbarHtml(id, value, ph, handler) {
  return `<div class="searchbar" role="search"><span class="sb-ic">${icon("search")}</span>
    <input id="${id}" type="search" aria-label="${esc(ph)}" aria-keyshortcuts="/" placeholder="${esc(ph)}" value="${esc(value || "")}" enterkeyhint="search"
      autocomplete="off" oninput="${handler}(this.value)">
    ${value ? `<button type="button" class="icon-btn" aria-label="清除" onclick="${handler}('')">${icon("close")}</button>` : ""}</div>`;
}

Object.assign(A, {
  async modalOk() {
    const st = modalState; if (!st || st.busy) return;
    if (st.onOk) {
      let keep;
      st.busy = true; // 连点两下只提交一次
      const btn = $("mask").querySelector(".m-actions > .btn:last-child"), spin = setTimeout(() => btn.classList.add("is-busy"), 150); // 快的不闪
      try { keep = await st.onOk(); } catch (e) { toast((e && e.error) || "操作失败"); return; }
      finally { st.busy = false; clearTimeout(spin); btn.classList.remove("is-busy"); }
      if (keep === false) return;
    }
    if (modalState === st) { modalState = null; renderModal(); }
  },
  modalCancel() {
    const st = modalState;
    modalState = null; renderModal();
    if (st && st.onCancel) st.onCancel();
  },
});

/* ---------- 尺码横排表：颜色与数量、物料每码规格、入库 / 出库 / 库存的按码展开都用，S、M、L… 列宽固定、上下对齐 ---------- */
const alCols = (n, tails, lead = "") => `<colgroup><col class="c-first">${lead}${'<col class="c-size">'.repeat(n)}${'<col class="c-tot">'.repeat(tails)}<col></colgroup>`;
/** sizes = [[尺码, 规格]]（规格没有写 ""），rows = [[行名 html, [每码一格 html], 合计 html]]；cls 给这张表加的类 */
function sizeGridHtml(sizes, rows, cls = "") {
  return `<div class="qtbl-wrap"><table class="qtbl al sz-grid ${cls}">${alCols(sizes.length, 1)}
    <thead><tr><th></th>${sizes.map(([s, spec]) => `<th>${esc(s)}${spec ? `<span class="sz-spec">${esc(spec)}</span>` : ""}</th>`).join("")}<th class="tot">合计</th><th></th></tr></thead>
    <tbody>${rows.map(([label, cells, tot]) => `<tr><td>${label}</td>${cells.map((c) => `<td>${c}</td>`).join("")}<td class="tot">${tot}</td><td></td></tr>`).join("")}</tbody>
  </table></div>`;
}

/** 行里的展开按钮（入库、出库、库存每行的「尺码」「明细」）：点了在这一行下面展开，箭头转下 */
const expandBtnHtml = (open, onclick, text) => `<button type="button" class="act-btn ghost x-tog" aria-expanded="${!!open}"
  onmousedown="event.preventDefault()" onclick="event.stopPropagation();${onclick}">${text}${icon("chevron")}</button>`;

/* ---------- 列表上面的筛选条（订单信息、采购合同、采购入库、采购出库、库存共用）：搜索框 + 几个下拉，只在前端筛 ---------- */
/** 这一页的筛选状态：换了页面 id（季节）就清空；paint = 只重画列表的函数（搜索框不丢焦点、输入法不断） */
function fbState(ns, id, keys, paint) {
  state.fb = state.fb || {};
  if (!state.fb[ns] || state.fb[ns].id !== id) state.fb[ns] = Object.assign({ id, kw: "" }, Object.fromEntries(keys.map((k) => [k, ""])));
  FB_PAINT[ns] = paint;
  return state.fb[ns];
}
const FB_PAINT = {};
/** 下拉的选项：去重、按中文排；值可以是 [值, 显示的字] */
const fbOpts = (list) => [...new Set(list.filter((v) => v !== null && v !== undefined && v !== ""))].sort((a, b) => String(a).localeCompare(String(b), "zh"));
/** 关键字有没有命中这几个字段（不分大小写） */
const fbHit = (kw, fields) => { const k = String(kw || "").trim().toLowerCase(); return !k || fields.some((x) => String(x ?? "").toLowerCase().includes(k)); };
/** 业务员筛选：一张单几个货号业务员不同是「、」连着的，按单个人筛 */
const spOf = (s) => String(s || "").split("、").filter(Boolean);
const spSel = (list) => ["sp", "全部业务员", "业务员", fbOpts(list.flatMap((x) => spOf(x.salesperson)))];
const spHit = (f, x) => !f.sp || spOf(x.salesperson).includes(f.sp);
/** sels = [[key, "全部工厂", "工厂", 选项数组]]（选项是值或 [值, 字]） */
function filterBarHtml(ns, ph, sels) {
  const f = state.fb[ns];
  const sel = ([key, all, label, opts]) => `<select class="in${f[key] ? " on" : ""}" aria-label="按${label}筛选" onchange="A.fbSet('${ns}','${key}',this)">
    <option value="">${all}</option>${opts.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(v)}"${String(f[key]) === String(v) ? " selected" : ""}>${esc(t)}</option>`; }).join("")}</select>`;
  return `<div class="filters"><input class="in f-kw" type="search" enterkeyhint="search" autocomplete="off" placeholder="${esc(ph)}" value="${esc(f.kw)}"
      aria-label="${esc(ph)}" aria-keyshortcuts="/" oninput="A.fbKw('${ns}',this.value)">
    <div class="f-chips">${sels.map(sel).join("")}</div></div>`;
}
Object.assign(A, {
  fbKw(ns, v) { state.fb[ns].kw = v; FB_PAINT[ns](); },
  fbSet(ns, key, el) { state.fb[ns][key] = el.value; el.classList.toggle("on", !!el.value); FB_PAINT[ns](); },
});
