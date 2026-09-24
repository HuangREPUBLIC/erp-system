"use strict";
// 订单表（订单总数及分数表）：正配装箱配比、裁剪/胶袋/纸盒总数，以及每种分数一块。版式照「2-货号-订单表」。
const { createGrid } = require("./grid");
const { sumValues } = require("./common");

const MIN_SIZE_SLOTS = 8; // 原表尺码占 C..J 共 8 列，合计在 K
const COLOR_ROWS = 4;

function buildOrderSheet({ doc, computed }) {
  const sizes = doc.sizes;
  const slots = Math.max(MIN_SIZE_SLOTS, sizes.length);
  const totalCol = 3 + slots;
  const cols = [10.19, 30.19, 15.08, 13.64, 9, 9, 9, 9, 13.64, 9, 13.64];
  while (cols.length < totalCol) cols.splice(cols.length - 1, 0, 9);
  const g = createGrid("订单表", { cols, defaultRowHeight: 18 });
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

  title(9, "裁剪总数", "总箱数", computed.totalBoxes);
  table(10, (k) => computed.cut.qty[k]);
  title(16, "胶袋总数", "胶袋箱数", computed.bag.boxes);
  table(17, (k) => computed.bag.qty[k]);
  title(23, "纸盒总数", "纸盒箱数", computed.box.boxes);
  table(24, (k) => computed.box.qty[k]);

  computed.packings.forEach((p, i) => {
    const r = 30 + i * 7;
    title(r, p.name, null, p.boxes, `分数（${i + 1}）`);
    table(r + 1, (k) => p.qty[k]);
  });
  return g;
}

module.exports = { buildOrderSheet };
