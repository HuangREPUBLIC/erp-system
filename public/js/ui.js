"use strict";
// 通用界面控件：弹窗（窄屏从底部升起、可下拉关闭，宽屏居中）、搜索框、表单弹窗的小帮手。

const isNarrow = () => !!(window.matchMedia && matchMedia("(max-width: 640px)").matches);

/**
 * modal({ title, body, html, wide, okText, cancelText, danger, cancelOnly, onOk })
 * onOk 返回 false 表示不关（比如校验没过）；可以是 async。
 */
function modal(opts) { modalState = opts; renderModal(); }
function renderModal() {
  const mask = $("mask");
  if (!modalState) {
    if (mask.classList.contains("show") && !mask.classList.contains("closing")) {
      mask.classList.add("closing");
      clearTimeout(renderModal._t);
      renderModal._t = setTimeout(() => {
        if (!modalState) { mask.classList.remove("show", "closing"); mask.innerHTML = ""; }
      }, 150);
    }
    syncOverlayHistory();
    return;
  }
  clearTimeout(renderModal._t);
  const o = modalState;
  mask.classList.remove("closing");
  mask.innerHTML = `<div class="modal${o.wide ? " wide" : ""}${o.cls ? ` ${o.cls}` : ""}" role="dialog" aria-modal="true" aria-labelledby="m-title">
    <div class="m-grab" aria-hidden="true"></div>
    <div class="m-title" id="m-title">${esc(o.title)}</div>
    ${o.body ? `<div class="m-body">${esc(o.body)}</div>` : ""}
    ${o.html ? `<div class="m-html">${o.html}</div>` : ""}
    <div class="m-actions">
      <button class="btn ghost" onclick="A.modalCancel()">${esc(o.cancelText || (o.cancelOnly ? "关闭" : "取消"))}</button>
      ${o.cancelOnly ? "" : `<button class="btn ${o.danger ? "danger" : ""}" onclick="A.modalOk()">${esc(o.okText || "确定")}</button>`}
    </div></div>`;
  // 点遮罩关闭；弹窗里有输入框时不这么做，免得手一滑把填了一半的内容丢了
  mask.onclick = (e) => {
    if (e.target === mask && !mask.querySelector(".modal input, .modal textarea, .modal select")) A.modalCancel();
  };
  mask.classList.add("show");
  const first = mask.querySelector(".modal input:not([type=checkbox]):not([type=file])");
  if (first && !isNarrow()) setTimeout(() => first.focus(), 60);
  // 弹窗里回车 = 确定（中文输入法组字时的回车不算）；data-own-enter 的输入框回车有自己的用处
  mask.querySelectorAll(".modal input:not([data-own-enter])").forEach((i) => {
    i.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) A.modalOk(); };
  });
  attachSheetDrag(mask.querySelector(".modal"));
  syncOverlayHistory();
}

// 底部面板下拉关闭：只在把手和标题上按住才算拖面板，面板里的内容照常滚动
function attachSheetDrag(sheet) {
  if (!sheet || !isNarrow()) return;
  const mask = $("mask");
  let y0 = null, dy = 0, pid = null;
  const down = (e) => {
    if (e.pointerType === "mouse") return;
    y0 = e.clientY; dy = 0; pid = e.pointerId;
    try { e.currentTarget.setPointerCapture(pid); } catch (x) { }
    sheet.classList.add("dragging");
  };
  const move = (e) => {
    if (y0 === null || e.pointerId !== pid) return;
    dy = Math.max(0, e.clientY - y0);
    sheet.style.transform = `translate3d(0,${dy}px,0)`;
    mask.style.setProperty("--mask-a", String(Math.max(0, 1 - dy / (sheet.offsetHeight || 400))));
  };
  const up = (e) => {
    if (y0 === null || e.pointerId !== pid) return;
    y0 = null;
    sheet.classList.remove("dragging");
    mask.style.removeProperty("--mask-a");
    if (dy > sheet.offsetHeight * 0.3) { sheet.style.transform = "translate3d(0,110%,0)"; A.modalCancel(); }
    else sheet.style.transform = "";
  };
  sheet.querySelectorAll(".m-grab, .m-title").forEach((h) => {
    h.addEventListener("pointerdown", down); h.addEventListener("pointermove", move);
    h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
  });
}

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
const dlList = (key) => (state.lookups && state.lookups.suggest && state.lookups.suggest[key]) || [];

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
  const key = dl.el.dataset.dl, v = dl.items[Number(btn.dataset.del)];
  const list = dlList(key), hidden = state.lookups.hidden || (state.lookups.hidden = {});
  const at = list.indexOf(v);
  if (at >= 0) list.splice(at, 1);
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
  const items = dlList(el.dataset.dl).filter((v) => !kw || v.toLowerCase().includes(kw));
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
  const cur = el.value.trim();
  dl.box.innerHTML = items.map((v, i) => `<div class="dl-opt">
    <button type="button" role="option" data-i="${i}" class="${v === cur ? "on" : ""}">${esc(v)}</button>
    <button type="button" class="dl-del" data-del="${i}" aria-label="从下拉里删除 ${esc(v)}" title="从下拉里删除">${icon("close")}</button></div>`).join("");
  dlPlace();
}

document.addEventListener("click", (e) => {
  const el = e.target.closest && e.target.closest("input[data-dl]");
  if (el) dlOpen(el, true);
  else if (!(dl.box && dl.box.contains(e.target))) dlClose();
});
document.addEventListener("focusin", (e) => { if (e.target.matches && e.target.matches("input[data-dl]")) dlOpen(e.target, true); });
document.addEventListener("input", (e) => { if (e.target.matches && e.target.matches("input[data-dl]") && !A._ime) dlOpen(e.target, false); });
document.addEventListener("focusout", (e) => { if (e.target === dl.el) setTimeout(() => { if (document.activeElement !== dl.el) dlClose(); }, 150); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && dl.box) { dlClose(); e.stopPropagation(); } }, true);
window.addEventListener("scroll", () => dlPlace(), true);
window.addEventListener("resize", () => dlPlace());

// 刚打的新值马上进下拉，同一页后面再填就能选（下次打开页面时服务器那边也有了）
document.addEventListener("change", (e) => {
  const el = e.target, key = el && el.dataset && el.dataset.dl, v = key && typeof el.value === "string" ? el.value.trim() : "";
  if (!v || !state.lookups || !state.lookups.suggest) return;
  const list = state.lookups.suggest[key] || (state.lookups.suggest[key] = []);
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
    <input id="${id}" type="search" placeholder="${esc(ph)}" value="${esc(value || "")}" enterkeyhint="search"
      autocomplete="off" oninput="${handler}(this.value)" ${IME_ATTRS}>
    ${value ? `<button type="button" class="icon-btn" aria-label="清除" onclick="${handler}('')">${icon("close")}</button>` : ""}</div>`;
}

Object.assign(A, {
  async modalOk() {
    const st = modalState; if (!st || st.busy) return;
    if (st.onOk) {
      let keep;
      st.busy = true; // 连点两下只提交一次
      try { keep = await st.onOk(); } catch (e) { toast((e && e.error) || "操作失败"); return; } finally { st.busy = false; }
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
