"use strict";
// 基础信息里的颜色管理、面料管理、辅料管理、工厂管理（基础数据库）：就是把录过的值（跟录入页的下拉是同一份）抽出来，也能手动加、改名、删；
// 改名、删除只影响以后挑，货号里已经填了的不动，手打一次又回来。
// 颜色只记「中文颜色 ↔ 意大利颜色」一对一对（色组里填一个带出另一个）；辅料标出录在哪类物料里；工厂带类型（可多选，决定进哪些供应商下拉）。

const MASTER_PAGES = {
  colors: { label: "颜色", ic: "palette" }, fabrics: { type: "fabric", label: "面料", ic: "fabric" },
  trims: { type: "trim", label: "辅料", ic: "trim" }, factories: { type: "factory", label: "工厂", ic: "factory" },
};
const FACTORY_TYPES = ["面料厂", "辅料厂", "印绣花厂", "服装工厂"];
// 辅料采购订单下面的三套条款（原文在 server/sheets/po-sheet.js 的 trimTerms），每家辅料厂选一套
const TERMS_LABEL = { 1: "条款一（含税不含运费）", 2: "条款二（胶袋纸盒要求 1–6）", 3: "条款三（追染色样 + 违约条款）" };
const NAME_LABEL = { color: "物料颜色", colorName: "色组颜色", fabric: "面料名称", trim: "辅料名称", factory: "名称" };

async function loadMasters() {
  const at = route, st = state.mst = { kw: "", ...(state.mst || {}) };
  const type = MASTER_PAGES[route.v].type || "pair";
  const r = await api("GET", type === "pair" ? "/color-pairs" : `/masters/${type}`);
  if (route !== at) return;
  if (st.type !== type) st.kw = "";
  Object.assign(st, { type, page: route.v, rows: r.rows });
}
LOADERS.colors = loadMasters;
LOADERS.fabrics = loadMasters;
LOADERS.trims = loadMasters;
LOADERS.factories = loadMasters;

const mstText = (v) => (Array.isArray(v) ? v.join(" ") : v === null || v === undefined ? "" : String(v));

function mstListHtml() {
  const st = state.mst, kw = st.kw.trim().toLowerCase(), meta = MASTER_PAGES[st.page];
  const shown = st.rows.filter((r) => !kw || Object.values(r).some((v) => mstText(v).toLowerCase().includes(kw)));
  if (!shown.length) return `<div class="card">${emptyHtml(kw ? "没找到" : `还没有${meta.label}`, meta.ic)}</div>`;
  const acts = (r) => { const i = st.rows.indexOf(r); return `<td class="r mst-acts t7 ed"><button type="button" class="act-btn ghost" onclick="A.mstEdit(${i})">修改</button>
    <button type="button" class="act-btn ghost danger" onclick="A.mstDel(${i})">删除</button></td>`; };
  const tags = (list) => list.map((t) => `<span class="tag grey">${esc(t)}</span>`).join("") || `<span class="muted">—</span>`;
  let head, rows;
  if (st.type === "pair") {
    head = `<th class="mst-no">序号</th><th>中文颜色</th><th>意大利颜色</th><th></th>`;
    rows = shown.map((r, n) => `<tr><td class="mst-no muted num tx">${n + 1}</td><td class="t1"><b>${esc(r.zh)}</b></td><td class="t2">${esc(r.it)}</td>${acts(r)}</tr>`);
  } else if (st.type === "factory") {
    head = `<th>名称</th><th>类型</th><th>负责人</th><th>辅料条款</th><th></th>`;
    rows = shown.map((r) => `<tr><td class="t1"><b>${esc(r.name)}</b></td><td class="t3">${tags(r.types)}</td><td class="${r.contact ? "t2" : "tx"}">${esc(r.contact || "—")}</td>
      <td class="tx">${r.types.includes("辅料厂") ? TERMS_LABEL[r.terms || 1] : `<span class="muted">—</span>`}</td>${acts(r)}</tr>`);
  } else {
    const kinds = st.type === "color" || st.type === "trim";
    head = `<th class="mst-no">序号</th><th>${meta.label}</th>${kinds ? "<th>用在</th>" : ""}<th></th>`;
    rows = shown.map((r, n) => `<tr><td class="mst-no muted num tx">${n + 1}</td><td class="t1"><b>${esc(r.name)}</b></td>
      ${kinds ? `<td class="t2">${tags(r.kinds.map((k) => ERP_CALC.KINDS[k]))}</td>` : ""}${acts(r)}</tr>`);
  }
  return `<div class="card"><div class="tbl-wrap"><table class="tbl cards mst-tbl mst-${st.type}"><thead><tr>${head}</tr></thead>
    <tbody>${rows.join("")}</tbody></table></div></div>`;
}

function vMasters() {
  const st = state.mst, meta = MASTER_PAGES[route.v];
  if (!st || st.page !== route.v || !st.rows) return skeletonHtml(4);
  return `<div class="stk-bar">${searchbarHtml("mst-q", st.kw, `搜${meta.label}`, "A.mstSearch")}
      <button type="button" class="btn mini ed" onclick="A.mstEdit(-1)">${icon("plus")}添加${meta.label}</button></div>
    <div id="mst-list">${mstListHtml()}</div>`;
}
const vColors = vMasters;
const vFabrics = vMasters;
const vTrims = vMasters;
const vFactories = vMasters;

/** 改 / 加的弹窗：r 是那一行，没有就是新加；只有名称，工厂再填负责人、勾类型 */
function mstFormHtml(type, r) {
  if (type === "pair") return mField("mf-zh", "中文颜色", r ? r.zh : "") + mField("mf-it", "意大利颜色", r ? r.it : "");
  const name = mField("mf-name", NAME_LABEL[type], r ? r.name : "");
  if (type !== "factory") return name;
  const types = r ? r.types : [];
  const terms = `<label class="m-field"><span>辅料条款</span><select class="in" id="mf-terms">${Object.entries(TERMS_LABEL)
    .map(([k, v]) => `<option value="${k}"${Number(k) === ((r && r.terms) || 1) ? " selected" : ""}>${v}</option>`).join("")}</select></label>`;
  return `${name}${mField("mf-contact", "负责人", r ? r.contact || "" : "")}${terms}
    <div class="m-field"><span>类型</span><div class="mst-types">${FACTORY_TYPES.map((t) => `<label class="mst-type">
      <input type="checkbox" name="mf-type" value="${t}"${types.includes(t) ? " checked" : ""}>${t}</label>`).join("")}</div></div>`;
}

Object.assign(A, {
  // 搜索只重画表格，输入框不换，光标和输入法不受影响
  mstSearch(v) {
    state.mst.kw = v;
    const box = $("mst-list"); if (box) box.innerHTML = mstListHtml();
  },
  /** i = 第几行，-1 = 新加 */
  mstEdit(i) {
    const st = state.mst, type = st.type, r = st.rows[i], label = MASTER_PAGES[st.page].label;
    modal({
      title: r ? `修改${label}` : `添加${label}`, html: mstFormHtml(type, r), okText: r ? "保存" : "添加",
      onOk: async () => {
        if (type === "pair") {
          st.rows = (await api("PUT", "/color-pairs", { zh: val("mf-zh"), it: val("mf-it"), from: r ? r.zh : null })).rows;
        } else {
          const body = { name: val("mf-name") };
          if (type === "factory") Object.assign(body, { types: [...$("mask").querySelectorAll("input[name=mf-type]:checked")].map((x) => x.value), contact: val("mf-contact"), terms: Number(val("mf-terms")) || 1 });
          if (r) body.from = { name: r.name };
          st.rows = (await api("PUT", `/masters/${type}`, body)).rows;
        }
        render();
        refreshLookups();
        toast(r ? "已保存" : "已添加");
      },
    });
  },
  mstDel(i) {
    const st = state.mst, r = st.rows[i];
    modal({
      title: `删除「${r.zh || r.name}」？`, body: "以后下拉里不再列出，货号里已经填了的不动。", danger: true, okText: "删除",
      onOk: async () => {
        st.rows = (await api("DELETE", st.type === "pair" ? "/color-pairs" : `/masters/${st.type}`, st.type === "pair" ? { zh: r.zh } : { name: r.name })).rows;
        render();
        refreshLookups();
        toast("已删除");
      },
    });
  },
});
