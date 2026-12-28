"use strict";
// 物料明细总表（整合同导出的第一页）：原表 70 列，每个货号至少占 100 行。
// 左半边（A..AK）是款式和物料，右半边（AM..BR）是配比、各分数和汇总的每色每码数量。
// 各段的起始行跟原表模板一致（面料第 11 行起、车缝辅料第 39 行起…），装不下时整块往下顺延。
// 色组超过 4 个、或用了 27 个标准尺码以外的新尺码时：每段按色组数加行，新尺码接在 BQ 后面（这样的块不再是老模板的位置）。
const { createGrid } = require("./grid");
const { SIZES, FIRST_SIZE_COLUMN } = require("../../shared/sizes");
const { kindLabel, linePics, BASIS } = require("../../shared/calc");
const { linesOf, sumValues } = require("./common");

const LEFT_HEADERS = [
  "序号", "类别", "货号", "款式号", "款式", "面料描述", "排产工厂", "胶袋决算", "纸盒决算", "标签", "采购合同号", "面料实发匹数",
  "面料色系/面料类别/物料品类", "使用部位", "供应商", "物料名称", "物料单价", "色组", "物料颜色", "面料门幅", "面料克重", "净单耗",
  "订料单耗", "确认单耗", "单位", "订单数", "出运数", "成本核算", "订料数", "用料数", "领料数", "订料金额", "附加费用", "领料金额",
  "加裁数/余欠料数", "面料成本", "车缝辅料成本", "", "色组", "颜色", "后缀", "箱数",
];
// 列号（1 起）
const C = Object.fromEntries(
  ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
    "AA", "AB", "AC", "AD", "AE", "AF", "AG", "AH", "AI", "AJ", "AK", "AL", "AM", "AN", "AO", "AP"].map((k, i) => [k, i + 1])
);
const LEFT_COLS = [5.5, 12.8, 11.5, 13.6, 14.1, 13.6, 12.8, 11.6, 9, 11.2, 10.7, 12.8, 19.9, 38.3, 12.8, 43.2, 11, 8.6, 22.8, 10.6,
  9, 9, 9, 9, 6.2, 11, 9, 13.4, 11, 11.5, 12.7, 14.9, 14.9, 9, 11, 15.6, 15.6, 1.5, 13, 22.6, 28.8, 11.7];

const FABRIC_ROWS_PER_COLOR = 7;
const MIN_ROWS = { sewing: 49, packing: 8, print: 1, labor: 2 };
const BLOCK_MIN = 100;
const PIC_ROW_HEIGHT = 48; // 有物料图的行撑高一点
const PIC_COL_WIDTH = 12; // 有物料图时左右两半中间那列（AL）放宽，图放这儿

/** 每块的色组行数：原表 4 行，色组更多时按实际 */
const colorRows = (doc) => Math.max(4, doc.colors.length);

/** 左半边：一个货号块的款式 + 物料 + 决算；返回用掉的行数 */
function writeLeft(g, s, { doc, computed, poNos, materialImages = {} }) {
  const pictured = new Set(); // 物料图只放在这条物料的第一行
  const n = colorRows(doc);
  const headRows = 6 + n; // 板师、排产工厂、订单配比、订单总数、胶袋/纸盒订单、1–n 组订单
  const byIdx = (idx) => doc.colors.find((c) => c.idx === idx);
  const ident = (row, style = "x_cell") => {
    [doc.seq, doc.category, doc.artNo, doc.modelNo, doc.modelName, doc.fabricDesc, doc.factory]
      .forEach((v, i) => g.set(row, i + 1, v, style));
  };
  const ratioTargets = (pack) => doc.packings.filter((p) => p.pack === pack && p.mode === "ratio").reduce((t, p) => t + (p.target || 0), 0);

  // 表头 10 行
  const labels = ["板师", "排产工厂", "订单配比", "订单总数(刷灰为正配总数)", "胶袋订单(刷灰为胶袋正配)", "纸盒订单(刷灰为纸盒正配)",
    ...Array.from({ length: n }, (_, i) => `${i + 1}组订单`)];
  labels.forEach((label, i) => {
    ident(s + i, i === 0 ? "x_first" : "x_cell");
    g.set(s + i, C.J, label, "x_cell");
  });
  g.set(s, C.O, doc.patternMaker, "x_cell").set(s + 1, C.O, doc.factory, "x_cell");
  g.set(s + 2, C.R, computed.perBox, "x_cell");
  g.set(s + 3, C.R, ratioTargets("bag") + ratioTargets("box"), "x_cell");
  g.set(s + 4, C.R, ratioTargets("bag"), "x_cell").set(s + 5, C.R, ratioTargets("box"), "x_cell");
  const qtyRows = [[s + 3, computed.basis.all], [s + 4, computed.basis.bag], [s + 5, computed.basis.box]];
  for (let k = 1; k <= n; k++) {
    const color = byIdx(k);
    const row = s + 5 + k;
    if (!color) continue;
    const rc = computed.colors.find((x) => x.idx === k);
    g.set(row, C.R, rc.ratioTotal, "x_cell").set(row, C.S, color.name, "x_cell");
    qtyRows.push([row, computed.basis.color[k]]);
  }
  for (const [row, q] of qtyRows) {
    g.set(row, C.Z, q.order, "x_cell").set(row, C.AA, q.ship, "x_cell").set(row, C.AI, q.ship - q.order, "x_cell");
  }

  // 物料：每一条物料行写一行
  const writeLine = (row, m, line, calc) => {
    ident(row);
    const pics = linePics(materialImages[m.id], m.lines.length, m.lines.indexOf(line));
    if (pics && !pictured.has(pics[0].id)) {
      pictured.add(pics[0].id);
      g.matPics(row, pics, C.AL, PIC_ROW_HEIGHT);
    }
    g.set(row, C.H, m.inBagCost ? "P" : null, "x_cell").set(row, C.I, m.inBoxCost ? "B" : null, "x_cell")
      // 采购合同号：物料行挂的采购合同；直接按老表数据算的（测试、导入预览）用老表上写的
      .set(row, C.J, kindLabel(m), "x_cell").set(row, C.K, (line.poId && poNos && poNos[line.poId]) || m.purchaseNo, "x_cell")
      .set(row, C.L, calc.bolts, "x_cell")
      .set(row, C.M, line.shade || m.label, "x_cell").set(row, C.N, line.part || m.part, "x_cell").set(row, C.O, m.supplier, "x_cell")
      .set(row, C.P, m.name, "x_cell").set(row, C.Q, line.price, "x_cell")
      .set(row, C.R, line.colorIdx ? `VAR.${line.colorIdx}` : null, "x_cell").set(row, C.S, line.color, "x_cell")
      .set(row, C.T, m.width || (/洗|成分/.test(m.label) ? doc.composition : null), "x_cell") // 洗标那行老表写面料成分，导入从这格读
      .set(row, C.U, m.gsm, "x_cell").set(row, C.V, m.netUse, "x_cell")
      .set(row, C.W, calc.orderUse, "x_cell").set(row, C.X, calc.confirmUse, "x_cell").set(row, C.Y, m.unit, "x_cell")
      .set(row, C.Z, calc.order, "x_cell").set(row, C.AA, calc.ship, "x_cell").set(row, C.AB, calc.unitCost, "x_cell")
      .set(row, C.AC, calc.buyMat, "x_cell").set(row, C.AD, calc.useMat, "x_cell").set(row, C.AE, calc.picked, "x_cell")
      .set(row, C.AF, calc.orderAmount, "x_cell").set(row, C.AG, calc.extraFee || null, "x_cell")
      .set(row, C.AH, calc.pickAmount, "x_cell").set(row, C.AI, m.kind === "labor" ? null : calc.surplus, "x_cell");
  };
  const matsOf = (kind) => doc.materials.map((m, i) => ({ m, calc: computed.materials[i] })).filter((x) => x.m.kind === kind);

  let row = s + headRows;
  // 面料：每个色组 7 行（原表模板），某色超过 7 条就改成按色依次往下排
  const perColor = Array.from({ length: n }, (_, i) => linesOf(doc, computed, "fabric", i + 1));
  if (perColor.every((list) => list.length <= FABRIC_ROWS_PER_COLOR)) {
    perColor.forEach((list, k) => list.forEach((x, i) => writeLine(row + k * FABRIC_ROWS_PER_COLOR + i, x.m, x.line, x.calc)));
    row += n * FABRIC_ROWS_PER_COLOR;
  } else {
    for (const list of perColor) for (const x of list) writeLine(row++, x.m, x.line, x.calc);
  }

  // 车缝辅料、包装、印花、工费：按色组算的物料每个色组占 1 行（VAR.1–n），其余占 1 行
  for (const kind of ["sewing", "packing", "print", "labor"]) {
    const start = row;
    for (const { m, calc } of matsOf(kind)) {
      if (m.basis === "color") {
        m.lines.forEach((line, j) => writeLine(row + line.colorIdx - 1, m, line, calc.lines[j]));
        for (let k = 1; k <= n; k++) if (!m.lines.some((l) => l.colorIdx === k)) { ident(row + k - 1); g.set(row + k - 1, C.R, `VAR.${k}`, "x_cell"); }
        row += n;
      } else {
        writeLine(row++, m, m.lines[0], calc.lines[0]);
      }
    }
    row = Math.max(row, start + MIN_ROWS[kind]);
  }

  // 决算两行
  const c = computed.costing;
  [["胶袋决算", "bag", c.bagExtras, c.bagCost], ["纸盒决算", "box", c.boxExtras, c.boxCost]].forEach(([label, key, extras, cost]) => {
    ident(row);
    g.set(row, C.J, label, "x_cost").set(row, C.O, doc.factory, "x_cost").set(row, C.Q, cost, "x_cost")
      .set(row, C.Y, "套", "x_cell").set(row, C.Z, computed.basis[key].order, "x_cell").set(row, C.AA, computed.basis[key].ship, "x_cell")
      .set(row, C.AB, extras, "x_cost").set(row, C.AJ, c.fabricPerPc, "x_cost").set(row, C.AK, c.sewingPerPc, "x_cost");
    row++;
  });
  return row - s;
}

/** 右半边：配比、各分数、汇总、按码订货；返回用掉的行数。layout = { sizes（表里全部尺码列的顺序）, totalCol } */
function writeRight(g, s, { doc, computed }, layout) {
  const n = colorRows(doc);
  const TOTAL_COL = layout.totalCol;
  const sizeCol = (size) => FIRST_SIZE_COLUMN + layout.sizes.indexOf(size);
  let row = s;
  const put = (label, k, qty, boxes) => {
    const color = doc.colors.find((c) => c.idx === k);
    g.set(row, C.AM, `VAR.${k}：`, "x_cell").set(row, C.AN, color ? color.name : null, "x_cell").set(row, C.AO, label, "x_cell");
    if (boxes !== undefined) g.set(row, C.AP, boxes, "x_cell");
    if (color && qty) {
      for (const size of doc.sizes) g.set(row, sizeCol(size), Number(qty[size]) || 0, "x_cell");
      g.set(row, TOTAL_COL, sumValues(qty), "x_cell");
    }
    row++;
  };

  for (let k = 1; k <= n; k++) put("配比", k, (doc.colors.find((c) => c.idx === k) || {}).ratio);

  for (const [pack, freeLabel] of [["bag", "PB胶袋非正配总数"], ["box", "PS纸盒非正配总数"]]) {
    const list = computed.packings.filter((p) => p.pack === pack);
    for (const p of list) for (let k = 1; k <= n; k++) put(p.name, k, p.qty[k] || {}, p.boxes);
    const free = list.filter((p) => p.mode === "free");
    const freeBoxes = free.reduce((t, p) => t + p.boxes, 0);
    for (let k = 1; k <= n; k++) {
      const sum = {};
      for (const p of free) for (const [size, v] of Object.entries(p.qty[k] || {})) sum[size] = (sum[size] || 0) + v;
      put(freeLabel, k, sum, freeBoxes);
    }
  }
  for (let k = 1; k <= n; k++) put(`${k}组胶袋总数`, k, computed.bag.qty[k]);
  for (let k = 1; k <= n; k++) put(`${k}组纸盒总数`, k, computed.box.qty[k]);
  for (let k = 1; k <= n; k++) put(`${k}组订单总数`, k, computed.cut.qty[k]);

  // 三行合计（不分色组）
  const totalRow = (label, qtyByColor, boxes) => {
    g.set(row, C.AO, label, "x_cell").set(row, C.AP, boxes, "x_cell");
    let all = 0;
    for (const size of doc.sizes) {
      const v = Object.values(qtyByColor).reduce((t, q) => t + (Number(q[size]) || 0), 0);
      all += v;
      g.set(row, sizeCol(size), v, "x_cell");
    }
    g.set(row, TOTAL_COL, all, "x_cell");
    row++;
  };
  totalRow("胶袋总数", computed.bag.qty, computed.bag.boxes);
  totalRow("纸盒总数", computed.box.qty, computed.box.boxes);
  totalRow("全部订单总数", computed.cut.qty, computed.totalBoxes);

  // 主标、尺码标、拉链这类按码订货的物料：填了每码规格（拉链长度）的先列一行规格（数字连单位：30cm），
  // 再按色组的每个色组一行数量，不按色组的（全部 / 胶袋 / 纸盒订单）一行
  const bySize = doc.materials.map((m, i) => ({ m, calc: computed.materials[i] })).filter((x) => x.m.bySize);
  for (const { m } of bySize) {
    const specs = m.sizeSpecs || {};
    if (!Object.keys(specs).length) continue;
    g.set(row, C.AO, `${m.label || m.name}规格`, "x_cell");
    for (const size of doc.sizes) g.set(row, sizeCol(size), specs[size] ? `${specs[size]}${m.sizeSpecUnit || ""}` : null, "x_cell");
    row++;
  }
  // 每码采购数 = 需要 − 已用库存（跟订料数那列、采购合同按码的一样）
  const buyBySize = (c) => (c.bySize && c.usedBySize
    ? Object.fromEntries(Object.entries(c.bySize).map(([s, q]) => [s, Math.round(Math.max(0, q - (c.usedBySize[s] || 0)) * 100) / 100])) : c.bySize);
  const byColor = bySize.filter((x) => x.m.basis === "color");
  for (let k = 1; k <= n; k++) {
    for (const { m, calc } of byColor) {
      const j = m.lines.findIndex((l) => l.colorIdx === k);
      put(m.label || m.name, k, j >= 0 ? buyBySize(calc.lines[j]) : null);
    }
  }
  for (const { m, calc } of bySize.filter((x) => x.m.basis !== "color")) {
    const qty = buyBySize(calc.lines[0]);
    g.set(row, C.AN, BASIS[m.basis], "x_cell").set(row, C.AO, m.label || m.name, "x_cell");
    for (const size of doc.sizes) g.set(row, sizeCol(size), Number(qty[size]) || 0, "x_cell");
    g.set(row, TOTAL_COL, sumValues(qty), "x_cell");
    row++;
  }
  return row - s;
}

/**
 * 整张总表：表头 + 每个货号一块。
 * template=true（导入模板）：所有列都露出来，方便照着填。
 */
function buildMasterSheet(items, { template = false } = {}) {
  const used = new Set(items.flatMap((ctx) => ctx.doc.sizes));
  const extra = [...used].filter((size) => !SIZES.includes(size));
  const sizes = [...SIZES, ...extra];
  const layout = { sizes, totalCol: FIRST_SIZE_COLUMN + sizes.length };
  const cols = [...LEFT_COLS, ...sizes.map(() => 9.4), 9.4];
  if (items.some(({ doc, materialImages = {} }) => doc.materials.some((m) => materialImages[m.id]))) cols[C.AL - 1] = PIC_COL_WIDTH;
  const g = createGrid("物料明细总表", { cols, defaultRowHeight: 18, freeze: { row: 1, col: 10 }, print: null });
  [...LEFT_HEADERS, ...sizes, "合计"].forEach((h, i) => g.set(1, i + 1, h, "x_head"));
  // 跟原表一样藏起来：H/I 是决算公式用的 P/B 标记列；尺码只露出这个合同用到的
  if (!template) g.hide(C.H, C.I, ...sizes.filter((size) => !used.has(size)).map((size) => FIRST_SIZE_COLUMN + sizes.indexOf(size)));
  let s = 2;
  for (const ctx of items) {
    const rows = Math.max(writeLeft(g, s, ctx), writeRight(g, s, ctx, layout));
    // 超过 100 行的块补到 100 的整数倍：下一个货号还从第 2、102、202… 行开始，导入时认得出来
    s += Math.ceil(Math.max(BLOCK_MIN, rows) / BLOCK_MIN) * BLOCK_MIN;
  }
  return g;
}

module.exports = { buildMasterSheet };
