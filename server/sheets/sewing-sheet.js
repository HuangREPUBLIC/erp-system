"use strict";
// 车缝物料表（导出整个订单勾「车缝物料」）：一个供应商一张 sheet，这家的几种表上下排。照用户给的「车缝物料-生成表格」，规矩跟包装物料一样（订货数 = 采购数，只列用到的码，横竖看表多宽）。
//   主标尺码标-区分颜色尺码：按码订的主标、尺码标、尺码号，同名同色同工厂几个货号合一行，每码一列 + 合计，最下面总计
//   <品类>-区分颜色尺寸：别的按码订的（拉链、砸头绳…），一个货号先一行各码尺寸，下面每个色组一行各码订单数
//   简介标+成分款式编码标：洗标、简介标，一条物料行一行，带物料图示
//   不区分尺寸的车缝辅料：剩下的，同一货号同一种料一个颜色一行，按供应商、品类排
const { createGrid } = require("./grid");
const { table, titled, styleCells, STYLE_HEAD, orderSizes, sum, printFor, bySupplier } = require("./packing-sheet");

const isLabel = (l) => /标|尺码号/.test(l.label || "");
const isWash = (l) => /洗标|简介/.test(l.label || "");
const sizesOf = (l) => Object.fromEntries((l.bySize || []).map(([s, , q]) => [s, q]));
const usedSizes = (lines) => orderSizes([...new Set(lines.flatMap((l) => (l.bySize || []).filter(([, , q]) => q).map(([s]) => s)))]);
const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
const varOf = (l) => (l.colorIdx ? `VAR.${l.colorIdx}：` : "不区分");

/** 主标尺码标：同品类同名同色同工厂合一行 */
function labelSheet(lines, imgOf) {
  const sizes = usedSizes(lines), m = new Map();
  for (const l of lines) {
    const k = JSON.stringify([l.label, l.name, l.color, l.style.factory]);
    const x = m.get(k) || { l, img: null, sizes: {}, sps: new Set() };
    for (const [s, q] of Object.entries(sizesOf(l))) x.sizes[s] = sum([x.sizes[s], q]);
    if (l.style.salesperson) x.sps.add(l.style.salesperson);
    x.img = x.img || imgOf(l.materialId);
    m.set(k, x);
  }
  const list = [...m.values()].sort((a, b) => zh(a.l.label, b.l.label) || zh(a.l.name, b.l.name) || zh(a.l.color, b.l.color) || zh(a.l.style.factory, b.l.style.factory));
  const head = ["物料品类", "物料名称", "物料颜色", "物料图示", "发往工厂", ...sizes, "合计", "业务员"];
  const rows = list.map((x) => { const qs = sizes.map((s) => x.sizes[s] || 0); return [x.l.label, x.l.name, x.l.color, null, x.l.style.factory, ...qs, sum(qs), [...x.sps].join("、")]; });
  const total = sizes.map((_, i) => sum(rows.map((r) => r[5 + i])));
  const g = table("主标尺码标-区分颜色尺码", head, [...rows, ["总计", "", "", null, "", ...total, sum(total), ""]], [11, 40, 24, 16, 16, ...sizes.map(() => 9), 11, 10], "主标尺码标");
  list.forEach((x, i) => { if (x.img) g.height(i + 3, 50).pictures(i + 3, [x.img], { col: 4 }); });
  return g;
}

/** 拉链、砸头绳这类：一个货号一行各码尺寸，下面每个色组一行各码订单数 */
function sizedSheet(label, lines) {
  const sizes = usedSizes(lines), rows = [];
  const byStyle = new Map();
  for (const l of lines) byStyle.set(l.styleId, [...(byStyle.get(l.styleId) || []), l]);
  for (const ls of byStyle.values()) {
    const spec = Object.fromEntries(ls.flatMap((l) => (l.bySize || []).filter(([, sp]) => sp).map(([s, sp]) => [s, sp])));
    rows.push([...styleCells(ls[0].style), "", "", "", `${label}尺寸`, ...sizes.map((s) => spec[s] || ""), null]);
    for (const l of ls) {
      const qs = sizes.map((s) => sizesOf(l)[s] || 0);
      rows.push([...styleCells(l.style), varOf(l), l.name, l.color, `${label}订单数`, ...qs, sum(qs)]);
    }
  }
  return table(`${label}-区分颜色尺寸`, [...STYLE_HEAD, "色组", `${label}名称`, `${label}颜色`, "", ...sizes, "合计"], rows,
    [9, 20, 10, 18, 22, 11, 11, 10, 40, 30, 14, ...sizes.map(() => 8), 9], label);
}

/** 洗标、简介标：一条物料行一行，带物料图示 */
function washSheet(lines, imgOf) {
  const rows = lines.map((l) => [...styleCells(l.style).slice(0, 6), l.name, l.color, null, l.orderMat, l.style.factory]);
  const g = table("简介标+成分款式编码标", [...STYLE_HEAD.slice(0, 6), "物料名称", "物料颜色", "物料图示", "订货数", "发往工厂"], rows, [7, 19, 9, 16, 19, 14, 24, 36, 16, 9, 12]);
  lines.forEach((l, i) => { const img = imgOf(l.materialId); if (img) g.height(i + 3, 50).pictures(i + 3, [img], { col: 9 }); });
  return g;
}

/** 不区分尺寸的：同一货号同一种料同一个颜色（几个色组）合一行，按供应商、品类、名称、货号、颜色排 */
function plainSheet(lines) {
  const m = new Map();
  for (const l of lines) {
    const k = JSON.stringify([l.materialId, l.color || ""]), x = m.get(k) || { l, qty: 0 };
    x.qty = sum([x.qty, l.orderMat]);
    m.set(k, x);
  }
  const list = [...m.values()].sort((a, b) => zh(a.l.supplier, b.l.supplier) || zh(a.l.label, b.l.label) || zh(a.l.name, b.l.name) || zh(a.l.style.artNo, b.l.style.artNo) || zh(a.l.color, b.l.color));
  const rows = list.map(({ l, qty }) => [l.style.salesperson, l.supplier, l.label, l.name, l.color, l.style.artNo, l.style.modelNo, l.style.modelName, l.style.fabricDesc, l.unit, qty, l.style.factory]);
  return table("不区分尺寸的车缝辅料", ["业务员", "供应商", "物料品类", "物料名称", "物料颜色", "货号", "款式号", "款式", "面料描述", "单位", "订货数", "发往工厂"], rows,
    [10, 13, 13, 36, 24, 14, 15, 21, 18, 6, 10, 13], "车缝辅料");
}

/** 几张表上下排成一张，中间空一行；列宽取各表里最宽的 */
function stack(name, grids) {
  const list = grids.map((g) => g.toJSON());
  const one = list.length === 1;
  const cols = Array.from({ length: Math.max(...list.map((g) => g.cols.length)) }, (_, i) => Math.max(...list.map((g) => g.cols[i] || 0)));
  const out = createGrid(name, { cols, defaultRowHeight: list[0].defaultRowHeight, print: one ? list[0].print : { ...printFor(cols), titleRows: null }, freeze: one ? list[0].freeze : null });
  let at = 0;
  for (const g of list) {
    for (const [r1, c1, r2, c2] of g.merges) out.merge(at + r1, c1, at + r2, c2);
    for (const { r, c, v, s } of g.cells) out.set(at + r, c, v, s);
    for (const [r, h] of Object.entries(g.rows)) out.height(at + Number(r), h);
    for (const p of g.pictures) out.pictures(at + p.r, p.images, { col: p.c, rows: p.n, span: p.span });
    at += g.cells.reduce((m, c) => Math.max(m, c.r), 0) + 1;
  }
  return out;
}

/** lines = purchaseOrders.sewingLines（已按勾的货号筛过），imgOf(materialId) = 物料图示，pre = 标题前面写的（订单号）→ 一个供应商一张 */
function buildSewingSheets(lines, imgOf = () => null, pre = "") {
  const live = lines.filter((l) => l.orderMat || (l.bySize && l.bySize.some(([, , q]) => q)));
  return bySupplier(live).map(([sup, ls]) => stack(`${sup}-车缝物料`, supplierTables(ls, imgOf, pre)));
}

/** 一个供应商的那几种表 */
function supplierTables(live, imgOf, pre) {
  const sized = live.filter((l) => l.bySize), plain = live.filter((l) => !l.bySize);
  const labels = sized.filter(isLabel), others = sized.filter((l) => !isLabel(l));
  const kinds = [...new Set(others.map((l) => l.label || l.name))];
  return [
    labels.length ? labelSheet(labels, imgOf) : null,
    ...kinds.map((k) => sizedSheet(k, others.filter((l) => (l.label || l.name) === k))),
    plain.some(isWash) ? washSheet(plain.filter(isWash), imgOf) : null,
    plain.some((l) => !isWash(l)) ? plainSheet(plain.filter((l) => !isWash(l))) : null,
  ].filter(Boolean).map((g) => titled(g, pre));
}

module.exports = { buildSewingSheets };
