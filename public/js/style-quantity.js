"use strict";
// 货号第 2 步「颜色与数量」：选尺码 → 色组和正配配比 → 勾这个货号用哪几种分数、填数量（展开填实裁、出运）→ 汇总。
// 码型和里面的尺码谁都能改（「管理码型」）；色组最多 MAX_COLORS 个。

const sizeGroups = () => (state.lookups && state.lookups.sizeGroups) || ERP_SIZES.SIZE_GROUPS;

/** 按码型的顺序排尺码；码型里已经删掉的尺码排在最后 */
function orderSizes(list) {
  const order = sizeGroups().flatMap((g) => g.sizes);
  return order.filter((s) => list.includes(s)).concat(list.filter((s) => !order.includes(s)));
}

/** 这个尺码有没有填过配比或数量（去掉前要问一声） */
function sizeHasData(d, s) {
  return d.colors.some((c) => Number(c.ratio[s]))
    || d.packings.some((p) => [p.qty, p.inQty, p.shipQty].some((m) => Object.values(m || {}).some((row) => row && Number(row[s]))));
}

/* ---------- 收起 / 展开：记在这台电脑上，换个货号也保持 ---------- */
const FOLD_KEY = "erp_fold";
const folds = (() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY)) || {}; } catch (e) { return {}; } })();
const folded = (key) => !!folds[key];
function setFold(key, on) {
  if (on) folds[key] = 1; else delete folds[key];
  try { localStorage.setItem(FOLD_KEY, JSON.stringify(folds)); } catch (e) { }
}
function foldBtnHtml(key) {
  const open = !folds[key], label = open ? "收起" : "展开";
  return `<button type="button" class="icon-btn sm fold-btn" data-fold="${esc(key)}" aria-expanded="${open}" aria-label="${label}" title="${label}"
    onclick="A.seFold(this.dataset.fold)">${icon("chevron")}</button>`;
}

/* ---------- 色组 × 尺码的表：列宽固定（色组列、每个尺码一样宽、合计类的列，最后一列空着占满），每张表的尺码列上下对齐 ---------- */
const FILL = "<td></td>";
const sizeHead = (d) => d.sizes.map((s) => `<th>${esc(s)}</th>`).join("");

function sizeChipsHtml(d) {
  const groups = sizeGroups();
  const cur = groups.find((g) => g.name === state.se.sizeGroup)
    || groups.find((g) => g.sizes.some((s) => d.sizes.includes(s))) || groups[0];
  const gi = groups.indexOf(cur);
  const tabs = groups.map((g, i) => {
    const n = g.sizes.filter((s) => d.sizes.includes(s)).length;
    return `<button type="button" role="tab" class="${g === cur ? "on" : ""}" aria-selected="${g === cur}"
      onclick="A.seSizeGroup(${i})">${esc(g.name)}${n ? `<span class="seg-n">${n}</span>` : ""}</button>`;
  }).join("");
  const chips = cur ? cur.sizes.map((s, j) => {
    const on = d.sizes.includes(s);
    return `<button type="button" class="chip ${on ? "on" : ""}" aria-pressed="${on}" onclick="A.seSize(${gi},${j})">${esc(s)}</button>`;
  }).join("") : "";
  // 已选的尺码在码型里亮着，点一下就去掉；只有码型里已经没有的尺码才另列出来，能去掉
  const inGroups = new Set(groups.flatMap((g) => g.sizes));
  const picked = d.sizes.map((s, k) => (inGroups.has(s) ? "" : `<span class="pick">${esc(s)}<button type="button" class="pick-add"
    title="加到「${esc(cur ? cur.name : "")}」码型" onclick="A.sizeGroupsEdit(${k})">${esc(`加到${cur ? cur.name : "码型"}`)}</button><button type="button" aria-label="去掉尺码 ${esc(s)}"
    onclick="A.seSizeDrop(${k})">${icon("close")}</button></span>`)).join("");
  const fold = folded("sizes");
  return `<section class="group ed" id="se-sizes"><div class="group-title">尺码${fold && d.sizes.length ? ` · ${esc(d.sizes.join(" "))}` : ""}<span class="right">
      <button class="link-btn" onclick="A.sizeGroupsEdit()">管理码型</button>${foldBtnHtml("sizes")}</span></div>
    ${fold ? "" : `<div class="card">${picked ? `<div class="picks">${picked}</div>` : ""}
      <div class="size-bar"><div class="size-types"><span class="seg" role="tablist" aria-label="码型">${tabs}</span></div>
      <div class="chips">${chips || `<span class="muted">这个码型还没有尺码</span>`}</div></div></div>`}</section>`;
}

function ratioTableHtml(d) {
  const fold = folded("ratio");
  const add = d.sizes.length && d.colors.length < ERP_CALC.MAX_COLORS
    ? `<button type="button" class="link-btn ed" onclick="A.seColorAdd()">＋ 色组</button>` : "";
  const title = `<div class="group-title">色组与正配配比${d.sizes.length ? ` · ${d.colors.length} 色` : ""}<span class="right">${add}${foldBtnHtml("ratio")}</span></div>`;
  if (fold) return `<section class="group" id="se-ratio">${title}</section>`;
  if (reading() && d.sizes.length) {
    const n = (v) => fmtInt(Number(v) || 0), { calc, extra } = state.se;
    return `<section class="group" id="se-ratio">${title}<div class="card">${sizeGridHtml(d.sizes.map((s) => [s, ""]), [
      ...d.colors.map((c, i) => [`<span class="var">VAR.${c.idx}</span>${esc(c.nameZh || "—")}<small>${esc(c.name || "")}</small>`, d.sizes.map((s) => n(c.ratio[s])), n(calc.colors[i].ratioTotal)]),
      ["每箱合计", d.sizes.map((s) => n(extra.ratioSum[s])), n(calc.perBox)]])}</div></section>`;
  }
  if (!d.sizes.length) return `<section class="group" id="se-ratio">${title}<div class="card">${emptyHtml("先选尺码")}</div></section>`;
  const rows = d.colors.map((c, i) => `<tr>
    <td class="c-color"><div class="cvar"><button type="button" class="icon-btn danger sm" aria-label="删除 VAR.${c.idx}" title="删除这个色组"
        onclick="A.seColorRemove(${i})">${icon("trash")}</button><span class="var">VAR.${c.idx}</span></div><input class="in cin name-in" style="text-align:left"
        value="${vOf(c.nameZh)}" placeholder="中文颜色" aria-label="VAR.${c.idx} 中文颜色" ${dlAttr("colorZh")} ${seAttr(`colors.${i}.nameZh`)}></td>
    <td><input class="in cin it-in" style="text-align:left" value="${vOf(c.name)}" placeholder="意大利颜色" aria-label="VAR.${c.idx} 意大利颜色"
        ${dlAttr("colorName")} ${seAttr(`colors.${i}.name`)}></td>
    ${d.sizes.map((s) => `<td><input class="in cin" value="${vOf(c.ratio[s])}" ${numAttr(`colors.${i}.ratio.${s}`)}></td>`).join("")}
    <td class="tot" data-c="colors.${i}.ratioTotal" data-f="int">${fmtInt(state.se.calc.colors[i].ratioTotal)}</td>${FILL}</tr>`).join("");
  const foot = d.colors.length ? `<tfoot><tr><td>每箱合计</td><td></td>${d.sizes.map((s) =>
    `<td data-x="ratioSum.${esc(s)}" data-f="int">${fmtInt(state.se.extra.ratioSum[s])}</td>`).join("")}
    <td class="tot" data-c="perBox" data-f="int">${fmtInt(state.se.calc.perBox)}</td>${FILL}</tr></tfoot>` : "";
  return `<section class="group" id="se-ratio">${title}
    <div class="card"><div class="qtbl-wrap"><table class="qtbl al ratio-tbl">${alCols(d.sizes.length, 1, `<col class="c-it">`)}
      <thead><tr><th>中文颜色</th><th class="l">意大利颜色</th>${sizeHead(d)}<th class="tot">小计</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${d.sizes.length + 4}" class="muted">还没有色组</td></tr>`}</tbody>${foot}</table></div></div></section>`;
}

/** 色组填了中文颜色带出意大利文，填了意大利文带出中文（一个意大利文对几个中文：这一行的中文对得上就不换，不然取第一个；对不上的中文清掉） */
function seColorPair(el) {
  const [, i, f] = el.dataset.p.split(".");
  const c = state.se.doc.colors[i], v = el.value.trim();
  const pairs = (state.lookups && state.lookups.colorPairs) || [];
  let other;
  if (f === "nameZh") {
    const p = pairs.find((x) => x.zh === v);
    if (!p || p.it === c.name) return;
    c.name = other = p.it;
  } else {
    const p = pairs.find((x) => x.it === v), mine = pairs.find((x) => x.zh === c.nameZh);
    if (mine && mine.it === v) return;
    if (p) other = p.zh; else if (mine) other = ""; else return;
    c.nameZh = other;
  }
  const box = document.querySelector(`[data-p="colors.${i}.${f === "nameZh" ? "name" : "nameZh"}"]`);
  if (box) box.value = other;
}

/* ---------- 订单 / 实裁 / 出运：色组那行、合计那行的名称格（整格都能点）展开成三行（默认收起，记在这台电脑上） ---------- */
const q3Open = (key) => !!folds["open:" + key];
/** 箭头自己不挂点击：点它冒泡到名称格上，只切一次（键盘回车、空格也一样） */
function q3Btn(key) {
  const open = q3Open(key), label = open ? "收起实裁、出运" : "展开实裁、出运";
  return `<button type="button" class="q3-tog" aria-expanded="${open}" aria-label="${label}" title="${label}">${icon("chevron")}</button>`;
}
/** 名称格整格能点 */
const q3Hit = (key) => `data-q3="${esc(key)}" onclick="A.seQ3(this.dataset.q3)"`;
const q3Lab = (t) => `<span class="q3-k">${t}</span>`;
/** 色组那格：箭头 · VAR.1 颜色 ·（展开时）订单 */
const q3Name = (col, key, open) => `<td class="c-name q3-hit" title="${esc(col.name || "")}" ${q3Hit(key)}>${q3Btn(key)}<span class="var">VAR.${col.idx}</span>${
  esc(col.name || "")}${open ? q3Lab("订单") : ""}</td>`;
/** 实裁、出运那行的合计：件数，下面小字是跟上一行差多少（没差不显示） */
const q3Tot = (path, dpath) => `<td class="tot"><span data-x="${path}" data-f="int">${fmtInt(getPath(state.se.extra, path))}</span><span
  class="q3-d" data-x="${dpath}" data-f="d">${fmtBy("d", getPath(state.se.extra, dpath))}</span></td>`;

/** 一种分数的色组 × 尺码表：正配是按配比算出来的数（只读），非正配是手填的格子；
 *  色组展开后下面两行是实裁、出运（件数，手填；空着的格子灰字照上一行带入） */
function pkTableHtml(k, cell) {
  const se = state.se, d = se.doc, x = se.extra.pk[k], p = d.packings[k];
  if (!d.sizes.length || !d.colors.length) return `<div class="hint" style="padding:0 14px 12px">先选尺码、加色组</div>`;
  const base = `pk:${p.packingId || p.name}`;
  const own = (field, from, what, idx) => d.sizes.map((s) => `<td><input class="in cin" value="${vOf(p[field][idx] && p[field][idx][s])}"
    placeholder="${fmtInt(se.calc.packings[k][from][idx][s])}" data-pv="packings.${k}.${from}.${idx}.${esc(s)}" data-f="int"
    aria-label="VAR.${idx} ${esc(s)} ${what}" ${numAttr(`packings.${k}.${field}.${idx}.${s}`)}></td>`).join("");
  const rows = d.colors.map((col) => {
    const key = `${base}:${col.idx}`, open = q3Open(key);
    const head = `<tr class="${open ? "q3-r q3-ord" : ""}">${q3Name(col, key, open)}
      ${d.sizes.map((s) => `<td>${cell(col.idx, s)}</td>`).join("")}
      <td class="tot" data-x="pk.${k}.row.${col.idx}" data-f="int">${fmtInt(x.row[col.idx])}</td>${FILL}</tr>`;
    return open ? `${head}
      <tr class="q3-r q3-inn"><td class="c-name">${q3Lab("实裁")}</td>${own("inQty", "qty", "实裁数", col.idx)}${
        q3Tot(`pk.${k}.inn.row.${col.idx}`, `pk.${k}.innD.row.${col.idx}`)}${FILL}</tr>
      <tr class="q3-r q3-ship"><td class="c-name">${q3Lab("出运")}</td>${own("shipQty", "inEff", "出运数", col.idx)}${
        q3Tot(`pk.${k}.ship.row.${col.idx}`, `pk.${k}.shipD.row.${col.idx}`)}${FILL}</tr>` : head;
  }).join("");
  const tkey = `${base}:tot`, topen = q3Open(tkey);
  const sub = (g, lab) => `<tr class="q3-r q3-${g}"><td>${q3Lab(lab)}</td>${d.sizes.map((s) =>
    `<td data-x="pk.${k}.${g}.col.${esc(s)}" data-f="int">${fmtInt(x[g].col[s])}</td>`).join("")}${q3Tot(`pk.${k}.${g}.tot`, `pk.${k}.${g}D.tot`)}${FILL}</tr>`;
  return `<div class="qtbl-wrap"><table class="qtbl al">${alCols(d.sizes.length, 1)}
    <thead><tr><th>色组</th>${sizeHead(d)}<th class="tot">合计</th><th></th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr class="${topen ? "q3-r q3-ord" : ""}"><td class="q3-hit" ${q3Hit(tkey)}>${q3Btn(tkey)}合计${topen ? q3Lab("订单") : ""}</td>${d.sizes.map((s) =>
      `<td data-x="pk.${k}.col.${esc(s)}" data-f="int">${fmtInt(x.col[s])}</td>`).join("")}
      <td class="tot" data-c="packings.${k}.total" data-f="int">${fmtInt(se.calc.packings[k].total)}</td>${FILL}</tr>${
      topen ? sub("inn", "实裁") + sub("ship", "出运") : ""}</tfoot>
  </table></div>`;
}

/** 分数卡片：名称、标签、目标/件数箱数在一行，右上角收起；收起后只剩这一行 */
function pkCardHtml(p, k, mid, cell) {
  const key = `pk:${p.packingId || p.name}`;
  const tag = p.mode === "ratio" ? `<span class="tag">正配</span>` : `<span class="tag warn">非正配</span>`;
  return `<div class="pk-card"><div class="pk-top"><div class="pk-name">${esc(p.name)}<span class="tag grey">${PACK_LABEL[p.pack]}</span>${tag}</div>
    ${mid}${foldBtnHtml(key)}</div>${folded(key) ? "" : pkTableHtml(k, cell)}</div>`;
}

function ratioPackingHtml(p, k) {
  const c = state.se.calc.packings[k];
  return pkCardHtml(p, k, `<label class="pk-line">目标 <input class="in" value="${vOf(p.target || "")}" placeholder="0" ${numAttr(`packings.${k}.target`)}> 件</label>
    <div class="pk-res">→ <b data-c="packings.${k}.boxes" data-f="int">${fmtInt(c.boxes)}</b> 箱 ·
      <b data-c="packings.${k}.total" data-f="int">${fmtInt(c.total)}</b> 件</div>`,
  (idx, s) => `<span data-c="packings.${k}.qty.${idx}.${esc(s)}" data-f="int">${fmtInt(c.qty[idx][s])}</span>`);
}

function freePackingHtml(p, k) {
  const c = state.se.calc.packings[k];
  return pkCardHtml(p, k, `<div class="pk-res"><b data-c="packings.${k}.total" data-f="int">${fmtInt(c.total)}</b> 件 ·
      <b data-c="packings.${k}.boxes" data-f="int">${fmtInt(c.boxes)}</b> 箱</div>`,
  (idx, s) => `<input class="in cin" value="${vOf(p.qty[idx] && p.qty[idx][s])}" ${numAttr(`packings.${k}.qty.${idx}.${s}`)}>`);
}

function packingsHtml(d) {
  if (!d.packings.length) return "";
  const chips = d.packings.map((p, k) => `<button type="button" class="chip ${p.used ? "on" : ""}" aria-pressed="${!!p.used}"
    onclick="A.sePkUse(${k})">${p.used ? "✓ " : ""}${esc(p.name)}</button>`).join("");
  const cards = d.packings.map((p, k) => (!p.used ? "" : p.mode === "ratio" ? ratioPackingHtml(p, k) : freePackingHtml(p, k))).join("");
  return `<section class="group" id="se-pk"><div class="group-title">分数</div>
    <div class="card ed"><div class="chips">${chips}</div></div>
    ${cards ? `<div class="pk-grid">${cards}</div>` : ""}</section>`;
}

/** 订单数量合计（sc = all）、胶袋 / 纸盒数量小计（bag / box）：每色每码 = 这几种分数加起来，最后一列是行合计；
 *  色组展开后下面是实裁、出运（只看，在上面分数里改）；最下面一块是所有色组的合计 */
function colorSummaryHtml(d, sc, name) {
  const x = state.se.extra.sum[sc];
  if (!d.colors.length || !x.n) return "";
  const fk = sc === "all" ? "summary" : "sum-" + sc, ok = sc === "all" ? "sum" : fk; // 合计沿用原来记住的展开键
  const title = `<div class="group-title hi${sc === "all" ? " deep" : ""}"><span class="hi-t">${name}</span><span class="right">${foldBtnHtml(fk)}</span></div>`;
  if (folded(fk)) return `<section class="group">${title}</section>`;
  const P = `sum.${sc}`;
  const cells = (g, idx) => d.sizes.map((s) => `<td data-x="${P}.${g}.cells.${idx}.${esc(s)}" data-f="int">${fmtInt(x[g].cells[idx][s])}</td>`).join("");
  const cols = (g) => d.sizes.map((s) => `<td data-x="${P}.${g}.col.${esc(s)}" data-f="int">${fmtInt(x[g].col[s])}</td>`).join("");
  const sub = (g, lab, idx) => `<tr class="q3-r q3-${g}"><td class="c-name">${q3Lab(lab)}</td>${cells(g, idx)}${
    q3Tot(`${P}.${g}.row.${idx}`, `${P}.${g}D.row.${idx}`)}${FILL}</tr>`;
  const subTot = (g, lab) => `<tr class="q3-r q3-${g}"><td>${q3Lab(lab)}</td>${cols(g)}${q3Tot(`${P}.${g}.tot`, `${P}.${g}D.tot`)}${FILL}</tr>`;
  const rows = d.colors.map((col) => {
    const key = `${ok}:${col.idx}`, open = q3Open(key);
    return `<tr class="${open ? "q3-r q3-ord" : ""}">${q3Name(col, key, open)}${cells("ord", col.idx)}
      <td class="tot" data-x="${P}.ord.row.${col.idx}" data-f="int">${fmtInt(x.ord.row[col.idx])}</td>${FILL}</tr>${
      open ? sub("inn", "实裁", col.idx) + sub("ship", "出运", col.idx) : ""}`;
  }).join("");
  const tk = `${ok}:tot`, topen = q3Open(tk);
  return `<section class="group">${title}<div class="card"><div class="qtbl-wrap"><table class="qtbl al">${alCols(d.sizes.length, 1)}
    <thead><tr><th>色组</th>${sizeHead(d)}<th class="tot">合计</th><th></th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot class="sum-foot"><tr class="${topen ? "q3-r q3-ord" : ""}"><td class="q3-hit" ${q3Hit(tk)}>${q3Btn(tk)}合计${topen ? q3Lab("订单") : ""}</td>${cols("ord")}
      <td class="tot" data-x="${P}.ord.tot" data-f="int">${fmtInt(x.ord.tot)}</td>${FILL}</tr>${
      topen ? subTot("inn", "实裁") + subTot("ship", "出运") : ""}</tfoot>
    </table></div></div></section>`;
}

function qtyStatsHtml() {
  const stat = (k, key, unit) => `<div class="stat"><div class="stat-k">${k}</div>
    <div class="stat-v"><span data-c="${key}" data-f="int">${fmtInt(getPath(state.se.calc, key))}</span><small>${unit}</small></div></div>`;
  return `<section class="group"><div class="stat-row five">
    ${stat("每箱件数", "perBox", "件")}${stat("总箱数", "totalBoxes", "箱")}${stat("订单总数", "cut.total", "件")}${stat("出运总数", "basis.all.ship", "件")}
    <div class="stat ${Math.abs(state.se.extra.over || 0) > 0.05 ? "bad" : ""}" id="se-over" title="出运总数 ÷ 订单总数 − 1，超过 ±5% 标红"><div class="stat-k">溢短装</div>
      <div class="stat-v"><span data-x="over" data-f="pct">${fmtBy("pct", state.se.extra.over)}</span></div></div>
  </div></section>`;
}

function vStyleQuantity() {
  const d = state.se.doc;
  return `${qtyStatsHtml()}${sizeChipsHtml(d)}${ratioTableHtml(d)}${packingsHtml(d)}${colorSummaryHtml(d, "bag", "胶袋数量小计")}${colorSummaryHtml(d, "box", "纸盒数量小计")}${colorSummaryHtml(d, "all", "订单数量合计")}`;
}

/* ---------- 管理码型（弹窗里改草稿，点保存才提交） ---------- */
let sgDraft = null;

/** 标准尺码按标准顺序插进去（XS 进普码会排在 S 前面），其它的接在最后 */
function sgInsert(sizes, v) {
  const rank = (x) => ERP_SIZES.SIZES.indexOf(x);
  const at = rank(v) < 0 ? -1 : sizes.findIndex((x) => rank(x) > rank(v));
  if (at < 0) sizes.push(v); else sizes.splice(at, 0, v);
}

function sgEditorHtml() {
  return `${sgDraft.map((g, i) => `<div class="sg-group">
      <div class="sg-head"><input class="in" value="${esc(g.name)}" placeholder="码型名称，比如 童码" data-own-enter="1"
          oninput="A.sgName(${i},this.value)">
        <button type="button" class="icon-btn danger" aria-label="删除码型 ${esc(g.name)}" onclick="A.sgRemove(${i})">${icon("trash")}</button></div>
      <div class="picks">${g.sizes.map((s, j) => `<span class="pick">${j ? `<button type="button" aria-label="${esc(s)} 往前挪"
          title="往前挪" onclick="A.sgMove(${i},${j})">‹</button>` : ""}${esc(s)}<button type="button" aria-label="删除尺码 ${esc(s)}"
          onclick="A.sgDrop(${i},${j})">${icon("close")}</button></span>`).join("")}
        <span class="sg-add"><input class="in" id="sg-new-${i}" placeholder="加尺码" autocomplete="off" data-own-enter="1"
          onkeydown="if(event.key==='Enter'&&!event.isComposing){event.preventDefault();A.sgAdd(${i})}">
          <button type="button" class="btn ghost mini" onclick="A.sgAdd(${i})">加</button></span></div>
    </div>`).join("")}
    <button type="button" class="btn ghost block" style="margin-top:12px" onclick="A.sgAddGroup()">＋ 加码型</button>`;
}

/** 只换弹窗内容，不整个重画（输入框焦点留在原地） */
function sgRedraw(focus) {
  modalState.html = sgEditorHtml();
  const box = $("mask").querySelector(".m-html");
  if (box) box.innerHTML = modalState.html;
  const el = focus && $(focus);
  if (el) el.focus();
}

Object.assign(A, {
  seSize(gi, j) {
    const d = state.se.doc;
    const size = sizeGroups()[gi].sizes[j];
    if (!d.sizes.includes(size)) {
      d.sizes = orderSizes(d.sizes.concat(size));
      seTouch();
      return render();
    }
    A.seSizeDrop(d.sizes.indexOf(size));
  },

  seSizeDrop(k) {
    const d = state.se.doc;
    const size = d.sizes[k];
    const drop = () => { d.sizes = d.sizes.filter((s) => s !== size); seTouch(); render(); };
    if (!sizeHasData(d, size)) return drop();
    modal({ title: `去掉尺码 ${size}？`, body: `${size} 的配比和数量会一起清掉。`, danger: true, okText: "去掉", onOk: drop });
  },

  seSizeGroup(i) {
    state.se.sizeGroup = sizeGroups()[i].name;
    render();
  },

  seQ3(key) {
    setFold("open:" + key, !q3Open(key));
    render();
  },

  seFold(key) {
    setFold(key, !folds[key]);
    render();
  },

  seColorAdd() {
    const d = state.se.doc;
    if (d.colors.length >= ERP_CALC.MAX_COLORS) return toast(`色组最多 ${ERP_CALC.MAX_COLORS} 个`);
    setFold("ratio", false); // 收着的时候点「加色组」：展开，才看得到新的那一行
    const idx = d.colors.length + 1;
    d.colors.push({ idx, name: "", nameZh: "", ratio: {} });
    // 按色组算的物料给新色组补一行
    for (const m of d.materials) {
      if (m.basis === "color") m.lines.push(emptyLine(idx));
    }
    seTouch();
    render();
  },

  seColorRemove(i) {
    const d = state.se.doc;
    const c = d.colors[i];
    // 后面的色组编号会往前挪，采购合同、入库出库按色组编号认物料行：这个或后面的色组进过采购合同就不让删
    if (d.materials.some((m) => m.lines.some((l) => l.colorIdx >= c.idx && (l.poId || (l.batches || []).length)))) {
      return toast(`VAR.${c.idx} 或后面的颜色已经进了采购合同，先在采购合同里去掉再删`);
    }
    const remove = () => {
      const k = c.idx;
      d.colors.splice(i, 1);
      d.colors.forEach((x, n) => { x.idx = n + 1; });
      // 物料行、非正配数量里的色组编号跟着往前挪
      for (const m of d.materials) {
        m.lines = m.lines.filter((l) => l.colorIdx !== k).map((l) => (l.colorIdx > k ? { ...l, colorIdx: l.colorIdx - 1 } : l));
      }
      const shift = (m) => {
        const q = {};
        for (const [key, row] of Object.entries(m || {})) {
          const n = Number(key);
          if (n < k) q[n] = row; else if (n > k) q[n - 1] = row;
        }
        return q;
      };
      for (const p of d.packings) { p.qty = shift(p.qty); p.inQty = shift(p.inQty); p.shipQty = shift(p.shipQty); }
      seTouch();
      render();
    };
    const used = c.name || Object.keys(c.ratio).length;
    if (!used) return remove();
    modal({ title: `删除 VAR.${c.idx} ${c.name}？`, body: "这个颜色的配比、数量，以及各物料里这个颜色的那一行会一起删掉。",
      danger: true, okText: "删除", onOk: remove });
  },

  /** 勾 / 取消这个货号用的分数；取消时填过的数量会清掉，先问一声 */
  sePkUse(k) {
    const p = state.se.doc.packings[k];
    const set = (used) => { p.used = used; if (!used) { p.target = 0; p.qty = {}; p.inQty = {}; p.shipQty = {}; } seTouch(); render(); };
    if (!p.used) return set(true);
    const has = Number(p.target) > 0
      || [p.qty, p.inQty, p.shipQty].some((m) => Object.values(m || {}).some((row) => Object.values(row || {}).some((v) => v !== null && v !== "")));
    if (!has) return set(false);
    modal({ title: `不用「${p.name}」了？`, body: "这个分数里填的数量会清掉。", danger: true, okText: "不用了", onOk: () => set(false) });
  },

  /** k：从「码型里没有的尺码」点进来，先把它放进当前码型的草稿里 */
  sizeGroupsEdit(k) {
    sgDraft = sizeGroups().map((g) => ({ name: g.name, sizes: [...g.sizes] }));
    const d = state.se && state.se.doc;
    if (d && k !== undefined) {
      const groups = sizeGroups();
      const cur = groups.find((g) => g.name === state.se.sizeGroup)
        || groups.find((g) => g.sizes.some((s) => d.sizes.includes(s))) || groups[0];
      sgInsert(sgDraft[groups.indexOf(cur)].sizes, d.sizes[k]);
    }
    modal({
      title: "管理码型", wide: true, html: sgEditorHtml(), okText: "保存",
      onOk: async () => {
        const groups = sgDraft.map((g) => ({ name: g.name.trim(), sizes: g.sizes }));
        if (groups.some((g) => !g.name)) { toast("每个码型都要有名称"); return false; }
        const r = await api("PUT", "/settings/size-groups", { sizeGroups: groups });
        state.lookups = { ...(state.lookups || {}), sizeGroups: r.sizeGroups };
        const d = state.se && state.se.doc;
        const sorted = d ? orderSizes(d.sizes) : [];
        if (d && sorted.join("\n") !== d.sizes.join("\n")) { d.sizes = sorted; seTouch(); }
        render();
        toast("码型已保存");
      },
    });
  },
  sgName(i, v) { sgDraft[i].name = v; },
  sgAdd(i) {
    const el = $("sg-new-" + i);
    const v = el ? el.value.trim() : "";
    if (!v) return;
    if (/[."'<>&`]/.test(v) || v.startsWith("__")) return toast("尺码里不能有小数点、引号、尖括号这类符号");
    if (sgDraft.some((g) => g.sizes.includes(v))) return toast(`尺码 ${v} 已经有了`);
    sgInsert(sgDraft[i].sizes, v);
    sgRedraw("sg-new-" + i);
  },
  sgMove(i, j) { const z = sgDraft[i].sizes; [z[j - 1], z[j]] = [z[j], z[j - 1]]; sgRedraw(); },
  sgDrop(i, j) { sgDraft[i].sizes.splice(j, 1); sgRedraw(); },
  sgRemove(i) {
    if (sgDraft.length <= 1) return toast("至少要有一个码型");
    sgDraft.splice(i, 1);
    sgRedraw();
  },
  sgAddGroup() {
    sgDraft.push({ name: "", sizes: [] });
    sgRedraw();
    const inputs = $("mask").querySelectorAll(".sg-head .in");
    if (inputs.length) inputs[inputs.length - 1].focus();
  },
});
