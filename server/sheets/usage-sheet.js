"use strict";
// 物料使用明细表（一个货号一张）：勾的货号里车缝辅料每条物料行一行，照纸面那张的列；色组没分的写「不区分」，有图的放物料图示（一个色组一张的按色组放）。
const { createGrid } = require("./grid");
const { linePics } = require("../../shared/calc");

const HEADERS = ["类别", "货号", "款式号", "款式", "面料描述", "排产工厂", "标签", "物料品类", "使用部位", "供应商", "物料名称", "色组", "物料颜色", "物料图示", "净单耗", "单位"];
const COLS = [10, 10, 10, 10, 10, 9, 9, 9, 13, 8, 24, 8, 22, 16, 7, 6];
const PIC = 14;
const LANDSCAPE_A4 = { orientation: "landscape", paperSize: 9, fitToPage: true, margins: { left: 0.2, right: 0.2, top: 0.3, bottom: 0.3 }, titleRows: "1:1" }; // A4 横着，缩到一页宽，每页都有表头

/** items = 各货号的 context（doc、materialImages）；supplier 给了只要这家的；没有车缝辅料的货号不出 */
const buildUsageSheets = (items, supplier = "") => items.map((ctx) => usageSheet(ctx, supplier)).filter(Boolean);

function usageSheet({ doc, materialImages = {} }, supplier) {
  const g = createGrid(`${doc.artNo}-物料使用明细表`, { cols: COLS, defaultRowHeight: 30, print: LANDSCAPE_A4, freeze: { row: 1, col: 0 } });
  HEADERS.forEach((h, i) => g.set(1, i + 1, h, "f_label"));
  g.height(1, 24);
  let r = 2;
  for (const m of doc.materials) {
    if (m.kind !== "sewing" || (supplier && m.supplier !== supplier)) continue;
    for (const [j, line] of m.lines.entries()) {
      const v = [doc.category, doc.artNo, doc.modelNo, doc.modelName, doc.fabricDesc, doc.factory, "车缝辅料", m.label, line.part || m.part,
        m.supplier, m.name, line.colorIdx ? `VAR.${line.colorIdx}` : "不区分", line.color, null, m.netUse, m.unit];
      v.forEach((x, i) => g.set(r, i + 1, x, "f_label"));
      g.matPics(r, linePics(materialImages[m.id], m.lines.length, j), PIC, 60);
      r++;
    }
  }
  return r > 2 ? g : null;
}

module.exports = { buildUsageSheets };
