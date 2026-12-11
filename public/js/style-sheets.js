"use strict";
// 货号第 5 步「业务资料」（以前叫三张表）：面料表、订单表、唛头表的网页预览，版式跟导出的 Excel 是同一份（服务器排好的表格模型）。

const PX_PER_CHAR = 7.2;   // Excel 列宽 1 个字符 ≈ 7 像素
const PX_PER_PT = 1.1;     // 行高、字号从磅换成像素，略放大一点在屏幕上好认

function cellCss(def) {
  if (!def) return "";
  const b = def.border || {};
  const side = (k, css) => (b[k] ? `${css}:${b[k] === "double" ? "3px double #000" : "1px solid #000"};` : "");
  return `font-family:${def.font.name},sans-serif;font-size:${Math.round(def.font.size * PX_PER_PT)}px;`
    + `font-weight:${def.font.bold ? 700 : 400};text-align:${def.h || "left"};vertical-align:${def.v || "middle"};`
    + `white-space:${def.wrap ? "pre-wrap" : "nowrap"};${def.fill ? `background:#${def.fill.slice(2)};` : ""}`
    + side("l", "border-left") + side("r", "border-right") + side("t", "border-top") + side("b", "border-bottom");
}

/** 单元格显示：按格式显示小数位（三位小数、整数、金额），普通数字最多 4 位小数 */
function cellText(v, def) {
  if (v === null || v === undefined) return "";
  if (typeof v !== "number") return esc(v);
  // 照 Excel 的数字格式显示，网页上看到的跟打开文件看到的一样（两位小数、千分位、单价至少两位）
  const f = (def && def.numFmt) || "";
  if (f.includes("¥")) return money(v);
  if (f.startsWith("0.000")) return v.toFixed(3);
  if (f.startsWith("0.00##")) return v.toFixed(Math.max(2, (String(Math.round(v * 1e4) / 1e4).split(".")[1] || "").length));
  if (f.startsWith("#,##0.00")) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (f.startsWith("0.00")) return v.toFixed(2);
  if (f === "0") return fmtInt(v);
  return String(Math.round(v * 10000) / 10000);
}

function gridHtml(g, styles) {
  const cells = new Map(g.cells.map((c) => [`${c.r},${c.c}`, c]));
  const hidden = new Set(g.hidden || []);
  const visible = (c1, c2) => { let n = 0; for (let c = c1; c <= c2; c++) if (!hidden.has(c)) n++; return n; };
  const span = new Map();
  const covered = new Set();
  for (const [r1, c1, r2, c2] of g.merges) {
    span.set(`${r1},${c1}`, [r2 - r1 + 1, visible(c1, c2)]);
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) covered.add(`${r},${c}`);
  }
  const maxRow = Math.max(0, ...g.cells.map((c) => c.r), ...g.merges.map((m) => m[2]));
  // 款式图：一行 3 张，每张占三分之一宽，按原比例缩到格子里（跟导出的 Excel 一样摆）
  const pics = new Map((g.pictures || []).map((p) => [p.r, p.images]));
  const ncol = g.cols.length;
  const widths = g.cols.map((w, i) => (hidden.has(i + 1) ? null : Math.round(w * PX_PER_CHAR)));
  // --w：整张表的宽，手机上按原宽摆、左右滑着看，不挤成一条
  let html = `<table class="xl" style="--w:${widths.reduce((a, b) => a + (b || 0), 0)}px"><colgroup>${widths.map((w) => (w == null ? "" : `<col style="width:${w}px">`)).join("")}</colgroup>`;
  for (let r = 1; r <= maxRow; r++) {
    const h = Math.round((g.rows[r] || g.defaultRowHeight || 18) * PX_PER_PT);
    html += `<tr style="height:${h}px">`;
    for (let c = 1; c <= ncol; c++) {
      const key = `${r},${c}`;
      if (covered.has(key) || hidden.has(c)) continue;
      const cell = cells.get(key);
      const def = cell && cell.s ? styles[cell.s] : null;
      const sp = span.get(key);
      const imgs = pics.get(r);
      const inner = imgs && sp ? `<div class="xl-pics">${imgs.map((im) => `<div class="xl-pic"><img src="/api/images/${encodeURIComponent(im.id)}"
        alt="款式图" loading="lazy" style="max-height:${h - 12}px"></div>`).join("")}</div>` : cell ? cellText(cell.v, def) : "";
      html += `<td${sp && sp[0] > 1 ? ` rowspan="${sp[0]}"` : ""}${sp && sp[1] > 1 ? ` colspan="${sp[1]}"` : ""} style="${cellCss(def)}">${inner}</td>`;
    }
    html += "</tr>";
  }
  return html + "</table>";
}

function vStyleSheets() {
  const se = state.se;
  if (!se.sheets || se.sheets === "loading") return skeletonHtml(6);
  if (se.sheets.error) return emptyHtml(se.sheets.error, "warn", `<button class="btn" onclick="A.seLoadSheets()">重试</button>`);
  const g = se.sheets.sheets[se.sheetIdx];
  return `<div class="sheet-tabs"><span class="seg" role="tablist">${se.sheets.sheets.map(({ name }, i) =>
    `<button type="button" class="${se.sheetIdx === i ? "on" : ""}" role="tab" aria-selected="${se.sheetIdx === i}" onclick="A.seSheet(${i})">${esc(name)}</button>`).join("")}</span></div>
    <div class="sheet-paper">${gridHtml(g, se.sheets.styles)}</div>`;
}

Object.assign(A, {
  async seLoadSheets() {
    const se = state.se;
    se.sheets = "loading";
    render();
    // 预览要用服务器上的数据：先把没存的修改存上
    if (!(await seFlush())) {
      se.sheets = { error: "还有修改没保存上，先处理页面顶部的保存问题" };
      return render();
    }
    try { se.sheets = await api("GET", `/styles/${se.id}/sheets`); }
    catch (e) { se.sheets = { error: (e && e.error) || "加载失败" }; }
    if (state.se === se && se.step === "sheets") render();
  },
  seSheet(i) { state.se.sheetIdx = i; render(); },
});
