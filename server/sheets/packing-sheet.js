"use strict";
// 包装物料表（导出整个订单勾「包装物料」）：照用户给的「包装物料-生成表格」，一种包装料一张，只出这 10 张，没用到的不出。
// 横版还是竖版看表多宽（printFor）；「胶袋尺码贴」尺码竖着一行一码、排产工厂一列，不分货号。订货数 = 采购合同上的采购数。
const { createGrid } = require("./grid");
const { SIZES } = require("../../shared/sizes");
const { split } = require("../../shared/calc");

/** 横竖看长短：列宽加起来竖版 A4 放得下（约 105 个字宽）就竖版，放不下横版；都缩到一页宽，表头每页都有 */
const printFor = (cols, titleRows = "1:1") => ({ orientation: cols.reduce((t, w) => t + w, 0) > 105 ? "landscape" : "portrait", paperSize: 9,
  fitToPage: true, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4 }, titleRows });
const STYLE_HEAD = ["业务员", "类别", "货号", "款式号", "款式", "面料描述", "排产工厂"];
const styleCells = (st) => [st.salesperson, st.category, st.artNo, st.modelNo, st.modelName, st.fabricDesc, st.factory];
const CODES = [["AB", "胶袋正配箱贴"], ["PB", "胶袋非正配箱贴"], ["AS", "纸盒正配箱贴"], ["PS", "纸盒非正配箱贴"]];
const sum = (list) => Math.round(list.reduce((t, v) => t + (Number(v) || 0), 0) * 100) / 100;
const orderSizes = (all) => [...SIZES.filter((s) => all.includes(s)), ...all.filter((s) => !SIZES.includes(s))];

/** 物料类别（label）→ 哪一张表；类别直接写表名的也认 */
const SHEETS = [["图片", ["图吊", "图片吊牌"]], ["外箱贴", ["箱贴"]], ["条形码", ["条形码"]], ["胶袋靠背板", ["垫板", "胶袋背板"]], ["胶袋", ["胶袋"]],
  ["纸盒", ["纸盒"]], ["纸盒靠背板", ["纸盒背板"]], ["纸盒印字拷贝纸", ["纸盒拷贝纸"]], ["素白防潮纸", []], ["胶袋尺码贴", ["尺码贴"]]];
const sheetOf = (label) => (String(label || "").includes("防潮纸") ? "素白防潮纸" : (SHEETS.find(([sheet, ls]) => sheet === label || ls.includes(label)) || [])[0]);

/** 名称里的尺寸：名称以类别开头的去掉类别（纸盒防潮纸-1107*26 → 107*26），否则从第一个数字起；名称里没有就看部位（老数据尺寸写在部位） */
function sizeOf(l) {
  const name = String(l.name || ""), label = String(l.label || "");
  const rest = (name.startsWith(label) && label ? name.slice(label.length) : name.replace(/^[^\d]*/, "")).trim();
  return rest || (/\d/.test(l.part || "") ? l.part : "");
}
const nameOf = (l, sheet) => String(l.name || "").replace(sizeOf(l), "").trim() || sheet;
const partOf = (l) => (/\d/.test(l.part || "") ? "" : l.part || "");

/** 第 1 行留给标题（titled 写），第 2 行表头，第 3 行起是数；title = 标题里「明细」前面那段 */
function table(name, head, rows, widths, title = name) {
  const cols = widths.slice(0, head.length); // 标题跨的就是这几列
  const g = createGrid(name, { cols, defaultRowHeight: 18, print: printFor(cols, "1:2"), freeze: { row: 2, col: 0 } });
  head.forEach((h, i) => g.set(2, i + 1, h, "k_head"));
  rows.forEach((vals, r) => vals.forEach((v, i) => g.set(r + 3, i + 1, v, "k_cell")));
  g.title = title;
  return g;
}
/** 每张表最上面一行标题，跨整张表宽：「FW2728订单 拉链明细」 */
function titled(g, pre) {
  g.merge(1, 1, 1, g.toJSON().cols.length, `${pre ? `${pre} ` : ""}${g.title}明细`, "k_title").height(1, 28);
  return g;
}

/** 图片：一个货号一行，图片总数 + 各色组（颜色、数量）两格一组 */
function pictureSheet(lines) {
  const by = groupByStyle(lines);
  const pairs = Math.max(1, ...by.map(([, ls]) => ls.filter((l) => l.colorIdx).length));
  const head = [...STYLE_HEAD, "图片总数", ...Array.from({ length: pairs * 2 }, (_, i) => `图片分色${Math.floor(i / 2) + 1}`)];
  const rows = by.map(([st, ls]) => [...styleCells(st), sum(ls.map((l) => l.orderMat)),
    ...ls.filter((l) => l.colorIdx).flatMap((l) => [l.colorName || l.color, l.orderMat])]);
  const g = table("图片", head, rows, [9, 20, 11, 24, 24, 16, 18, 11, ...Array(pairs * 2).fill(10.6)]);
  for (let i = 0; i < pairs; i++) g.merge(2, 9 + i * 2, 2, 10 + i * 2, `图片分色${i + 1}`, "k_head");
  return g;
}

/** 外箱贴：一个货号一行，AB / PB / AS / PS 各一列 + 合计；没设成按分数的只写合计 */
function boxLabelSheet(lines) {
  const rows = groupByStyle(lines).map(([st, ls]) => {
    const packs = ls.filter((l) => l.pack && l.pack.byCode);
    const qs = CODES.map(([c]) => (packs.length ? sum(packs.map((l) => l.pack.byCode[c])) : null));
    return [...styleCells(st), ...qs, sum(ls.map((l) => l.orderMat))];
  });
  return table("外箱贴", [...STYLE_HEAD, ...CODES.map(([c, w]) => `${w}/${c}`), "合计-"], rows, [7, 16, 9, 24, 22, 13, 17, 16, 18, 16, 18, 8]);
}

/** 条形码：货号 × 色组 × 后缀一行，每码一列（只列用到的码）+ 合计；不按码的只写合计 */
function barcodeSheet(lines) {
  const list = lines.flatMap((l) => {
    if (l.pack && l.pack.rows) return l.pack.rows.map((r) => ({ st: l.style, var: `VAR.${r.colorIdx}：`, color: r.color, code: r.code, sizes: r.sizes }));
    const sizes = l.bySize ? Object.fromEntries(l.bySize.map(([s, , q]) => [s, q])) : null;
    return [{ st: l.style, var: l.colorIdx ? `VAR.${l.colorIdx}：` : "", color: l.colorName || l.color, code: "", sizes, total: l.orderMat }];
  });
  const sizes = orderSizes([...new Set(list.flatMap((x) => Object.keys(x.sizes || {}).filter((s) => x.sizes[s])))]);
  const rows = list.map((x) => {
    const qs = sizes.map((s) => (x.sizes ? x.sizes[s] || 0 : null));
    return [...styleCells(x.st), x.var, x.color, x.code, ...qs, x.sizes ? sum(qs) : x.total];
  });
  return table("条形码", [...STYLE_HEAD, "色组", "颜色", "后缀", ...sizes, "合计"], rows, [8, 14, 8, 24, 19, 11, 12, 8, 14, 5, ...sizes.map(() => 6), 8]);
}

/** 胶袋靠背板 / 胶袋 / 纸盒 / 纸盒靠背板 / 纸盒印字拷贝纸：一条物料行一行 */
function plainSheet(sheet, lines) {
  const bag = sheet === "胶袋靠背板", qtyHead = bag || sheet === "胶袋" ? "订货数" : "订单数"; // 表头照参考表
  const head = [...STYLE_HEAD, "物料名称", ...(bag ? [] : ["物料颜色"]), bag ? "垫板尺寸" : sheet === "胶袋" ? "胶袋尺寸" : "物料尺寸", qtyHead, "单位"];
  const rows = lines.map((l) => [...styleCells(l.style), nameOf(l, sheet), ...(bag ? [] : [l.color]), sizeOf(l), l.orderMat, l.unit]);
  return table(sheet, head, rows, [7, 18, 10, 22, 18, 12, 17, 16, 22, 14, 11, 6]);
}

/** 素白防潮纸：部位、色组、订单数 × 单耗 */
function moistureSheet(lines) {
  const head = ["业务员", "系列", "货号", "款式号", "款式", "面料描述", "发往工厂", "物料名称", "应用部位", "应用色组", "物料尺寸", "订单数", "单耗", "防潮纸订货数", "单位"];
  const rows = lines.map((l) => [...styleCells(l.style), nameOf(l, "素白防潮纸"), partOf(l), l.colorIdx ? `第${l.colorIdx}色组` : "不区分", sizeOf(l),
    l.order, l.netUse, l.orderMat, l.unit]);
  return table("素白防潮纸", head, rows, [9.5, 19, 11, 20, 8.4, 8.4, 12.4, 13, 17.6, 19, 13.4, 9.5, 7.8, 15, 7.6]);
}

/** 胶袋尺码贴（竖版）：不分货号，尺码一行、排产工厂一列；不按码订的照这种料各码的件数把订料数分到各码 */
function sizeStickerSheet(lines) {
  const factories = [...new Set(lines.map((l) => l.style.factory || "待定"))];
  const qty = new Map(), spec = new Map();
  for (const l of lines) {
    let per;
    if (l.bySize) {
      per = l.bySize.map(([s, sp, q]) => { if (sp) spec.set(s, sp); return [s, q]; });
    } else {
      const ss = Object.keys(l.sizePieces || {}), qs = split(l.orderMat, ss.map((s) => l.sizePieces[s]), l.toInt);
      per = ss.map((s, i) => [s, qs[i]]);
    }
    const f = l.style.factory || "待定";
    for (const [s, q] of per) {
      const m = qty.get(s) || new Map();
      m.set(f, (m.get(f) || 0) + (Number(q) || 0));
      qty.set(s, m);
    }
  }
  const sizes = orderSizes([...qty.keys()].filter((s) => [...qty.get(s).values()].some(Boolean)));
  const cols = [9, 9, 25, ...factories.map(() => 18)];
  const g = createGrid("胶袋尺码贴", { cols, defaultRowHeight: 30, print: printFor(cols, "1:3"), freeze: { row: 3, col: 3 } });
  g.title = "胶袋尺码贴";
  const sps = [...new Set(lines.map((l) => l.style.salesperson).filter(Boolean))].join("、");
  g.set(2, 3, `业务员：${sps}`, "k_shead");
  g.merge(2, 4, 2, 3 + factories.length, "排产工厂", "k_shead");
  g.set(3, 3, "尺码", "k_shead");
  factories.forEach((f, i) => g.set(3, 4 + i, f, "k_shead"));
  sizes.forEach((s, r) => {
    g.set(r + 4, 3, spec.has(s) ? `${s}\n${spec.get(s)}` : s, "k_size");
    if (spec.has(s)) g.height(r + 4, 50);
    factories.forEach((f, i) => g.set(r + 4, 4 + i, qty.get(s).get(f) || 0, "k_size"));
  });
  return g;
}

/** 按供应商分开（供应商 A-Z，没填的放最后）→ [[供应商, 物料行…]] */
function bySupplier(lines) {
  const m = new Map();
  for (const l of lines) {
    const k = l.supplier || "";
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(l);
  }
  return [...m].sort(([a], [b]) => !a - !b || a.localeCompare(b, "zh-CN", { numeric: true })).map(([s, ls]) => [s || "未填供应商", ls]);
}

/** 同一个货号的几条物料行合在一起（照出现的顺序）→ [[货号信息, 物料行…]] */
function groupByStyle(lines) {
  const m = new Map();
  for (const l of lines) {
    if (!m.has(l.styleId)) m.set(l.styleId, [l.style, []]);
    m.get(l.styleId)[1].push(l);
  }
  return [...m.values()];
}

const BUILD = { 图片: pictureSheet, 外箱贴: boxLabelSheet, 条形码: barcodeSheet, 素白防潮纸: moistureSheet, 胶袋尺码贴: sizeStickerSheet };

/** lines = purchaseOrders.packingLines（已按勾的货号筛过），pre = 标题前面写的（订单号）→ 有料的那几张 */
function buildPackingSheets(lines, pre = "") {
  return SHEETS.map(([sheet]) => {
    const mine = lines.filter((l) => sheetOf(l.label) === sheet && (l.orderMat || (l.bySize && l.bySize.some(([, , q]) => q))));
    return mine.length ? titled(BUILD[sheet] ? BUILD[sheet](mine) : plainSheet(sheet, mine), pre) : null;
  }).filter(Boolean);
}

module.exports = { buildPackingSheets, bySupplier, sheetOf, sizeOf, table, titled, printFor, styleCells, STYLE_HEAD, orderSizes, sum };
