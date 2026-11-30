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
  mask.innerHTML = `<div class="modal${o.wide ? " wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="m-title">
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
// 录过的值（成分、颜色、物料名称、单位、供应商…）从 /api/lookups 来，输入框带 list="dl-xxx" 就能下拉挑，也能直接打新的。
const dlId = (key) => "dl-" + key.replace(/\./g, "-");
const dlAttr = (key) => `list="${dlId(key)}"`;

async function loadLookups() {
  const r = await api("GET", "/lookups");
  state.lookups = r;
  $("dl-host").innerHTML = Object.entries(r.suggest).map(([k, list]) =>
    `<datalist id="${dlId(k)}">${list.map((v) => `<option value="${esc(v)}"></option>`).join("")}</datalist>`).join("");
}
/** 进录入页时拉一次；拉不到不耽误录入（只是没下拉） */
const refreshLookups = () => loadLookups().catch(() => { if (!state.lookups) state.lookups = { sizeGroups: ERP_SIZES.SIZE_GROUPS, suggest: {} }; });

// 刚打的新值马上进下拉，同一页后面再填就能选（下次打开页面时服务器那边也有了）
document.addEventListener("change", (e) => {
  const el = e.target, list = el && el.list, v = el && typeof el.value === "string" ? el.value.trim() : "";
  if (!list || !v || [...list.options].some((o) => o.value === v)) return;
  const o = document.createElement("option");
  o.value = v;
  list.insertBefore(o, list.firstChild);
});

function searchbarHtml(id, value, ph, handler) {
  return `<div class="searchbar" role="search"><span class="sb-ic">${icon("search")}</span>
    <input id="${id}" type="search" placeholder="${esc(ph)}" value="${esc(value || "")}" enterkeyhint="search"
      autocomplete="off" oninput="${handler}(this.value)" ${IME_ATTRS}>
    ${value ? `<button type="button" class="icon-btn" aria-label="清除" onclick="${handler}('')">${icon("close")}</button>` : ""}</div>`;
}

Object.assign(A, {
  async modalOk() {
    const st = modalState; if (!st) return;
    if (st.onOk) {
      let keep;
      try { keep = await st.onOk(); } catch (e) { toast((e && e.error) || "操作失败"); return; }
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
