"use strict";
// 订单表（订单总数及分数表）：正配装箱配比、裁剪/胶袋/纸盒总数（胶袋、纸盒没有的不出），以及这个货号用到的每种分数一块。版式照「2-货号-订单表」。
// 每块的色组行数跟着实际色组数走（原表固定 4 行；照原表逐格核对时传 minColors = 4）。
const { createGrid } = require("./grid");
const { sumValues } = require("./common");

const MIN_SIZE_SLOTS = 8; // 原表尺码占 C..J 共 8 列，合计在 K

function buildOrderSheet({ doc, computed }, { minColors = 1 } = {}) {
  const sizes = doc.sizes;
  const slots = Math.max(MIN_SIZE_SLOTS, sizes.length);
  const totalCol = 3 + slots;
  const cols = [10.19, 30.19, 15.08, 13.64, 9, 9, 9, 9, 13.64, 9, 13.64];
  while (cols.length < totalCol) cols.splice(cols.length - 1, 0, 9);
  const g = createGrid("订单表", { cols, defaultRowHeight: 18 });
  const COLOR_ROWS = Math.max(minColors, doc.colors.length);
  const H = COLOR_ROWS + 3; // 一块：标题 + 表头 + 色组 + 合计
  for (let i = sizes.length; i < slots; i++) g.hide(3 + i); // 没用到的尺码空列不显示
  const colorOf = (idx) => doc.colors.find((c) => c.idx === idx);

  /** 一块表：表头 + 4 行色组 + 合计数；qtyOf(idx) 返回该色组 {尺码: 件数} */
  function table(r, qtyOf) {
    g.set(r, 1, "色组", "o_a").set(r, 2, "颜色", "o_b");
    for (let i = 0; i < slots; i++) g.set(r, 3 + i, sizes[i] || null, "o_cell");
    g.set(r, totalCol, "合计", "o_cell");
    const colSums = {};
    for (let k = 1; k <= COLOR_ROWS; k++) {
      const row = r + k;
      const color = colorOf(k);
      g.set(row, 1, `VAR.${k}：`, "o_a").set(row, 2, color ? color.name : null, "o_b");
      const qty = color ? qtyOf(k) || {} : null;
      sizes.forEach((s, i) => {
        const v = qty ? Number(qty[s]) || 0 : null;
        if (qty) colSums[s] = (colSums[s] || 0) + v;
        g.set(row, 3 + i, v, "o_cell");
      });
      for (let i = sizes.length; i < slots; i++) g.set(row, 3 + i, null, "o_cell");
      g.set(row, totalCol, qty ? sumValues(qty) : null, "o_cell");
    }
    const sumRow = r + COLOR_ROWS + 1;
    g.merge(sumRow, 1, sumRow, 2, "合计数", "o_a");
    sizes.forEach((s, i) => g.set(sumRow, 3 + i, colSums[s] || 0, "o_cell"));
    for (let i = sizes.length; i < slots; i++) g.set(sumRow, 3 + i, null, "o_cell");
    g.set(sumRow, totalCol, sumValues(colSums), "o_cell");
  }

  /** 每块上面那行标题：名称 … 箱数 箱 … 分数（n） */
  function title(r, name, boxLabel, boxes, tag) {
    g.set(r, 1, name, "o_sec");
    if (boxLabel) g.set(r, 3, boxLabel, "o_sec");
    g.set(r, 5, boxes, "o_secC").set(r, 6, "箱", "o_sec");
    if (tag) g.set(r, totalCol - 1, tag, "o_sec");
    g.height(r, 30);
  }

  g.set(1, 2, doc.artNo, "o_titleR").set(1, 3, "订单总数及分数表", "o_title").height(1, 30);
  g.set(2, 1, "正配装箱配比", "o_sec").height(2, 30);
  table(3, (k) => colorOf(k).ratio);

  // 一块接一块往下排；胶袋 / 纸盒一件都没有的那块不出（只做胶袋的货号就没有纸盒总数）
  let r = 2 + H;
  const block = (name, boxLabel, boxes, qtyOf, tag) => { title(r, name, boxLabel, boxes, tag); table(r + 1, qtyOf); r += H; };
  const any = (part) => Object.values(part.qty || {}).some((q) => sumValues(q || {}) > 0);
  block("裁剪总数", "总箱数", computed.totalBoxes, (k) => computed.cut.qty[k]);
  if (any(computed.bag)) block("胶袋总数", "胶袋箱数", computed.bag.boxes, (k) => computed.bag.qty[k]);
  if (any(computed.box)) block("纸盒总数", "纸盒箱数", computed.box.boxes, (k) => computed.box.qty[k]);

  // 只列这个货号用到的分数（没标 used 的老数据按有没有数量算）
  const used = computed.packings.filter((p, i) => {
    const flag = (doc.packings[i] || {}).used;
    return flag === undefined ? p.total > 0 : flag;
  });
  used.forEach((p, i) => block(p.name, null, p.boxes, (k) => p.qty[k], `分数（${i + 1}）`));
  return g;
}

module.exports = { buildOrderSheet };
