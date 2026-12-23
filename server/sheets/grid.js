"use strict";
// 表格模型：一张表的单元格、合并格、列宽、隐藏列、行高、打印设置、图片。
// 三张表先排成这个模型，导出时写成 xlsx，网页预览时渲染成 HTML 表格，两边版式完全一样。

const PIC_COL = 20; // 一格放几张物料图时，那一列至少这么宽，不然图太小

const PORTRAIT_A4 = { orientation: "portrait", paperSize: 9, fitToPage: true, margins: { left: 0.16, right: 0.16, top: 0.21, bottom: 0.21 } };

function createGrid(name, { cols: widths, defaultRowHeight = 18, print = PORTRAIT_A4, freeze = null } = {}) {
  const cols = [...widths];
  const cells = new Map();
  const hidden = []; // 列号（1 起）：没用到的尺码列、只给公式用的标记列，照原表藏起来
  const rows = {};
  const merges = [];
  const pictures = []; // [{ r, c, n, span, per, images: [{ id, width, height }] }]
  const key = (r, c) => r * 1000 + c;

  const grid = {
    name,
    /** 写一格；v 为空时只落样式（边框） */
    set(r, c, v, s) {
      const empty = v === undefined || v === null || v === "";
      const prev = cells.get(key(r, c));
      if (empty && !s) return grid;
      cells.set(key(r, c), { r, c, v: empty ? (prev ? prev.v : null) : v, s: s || (prev && prev.s) || null });
      return grid;
    },
    /** 合并一片区域，值写在左上角，样式铺满整片（Excel 的边框是按格子画的） */
    merge(r1, c1, r2, c2, v, s) {
      merges.push([r1, c1, r2, c2]);
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) grid.set(r, c, r === r1 && c === c1 ? v : null, s);
      return grid;
    },
    hide(...cs) {
      hidden.push(...cs);
      return grid;
    },
    height(r, h) {
      rows[r] = h;
      return grid;
    },
    /** 几张图横着平分、按原比例缩放，放进第 col 列起 span 列、从 r 起 rows 行那一片（导出和网页预览各自排）；per = 几张一排，没给就全在一排 */
    pictures(r, images, at) {
      pictures.push({ r, images, c: at.col, n: at.rows || 1, span: at.span || 1, per: at.per });
      return grid;
    },
    /** 一条物料的图（最多 6 张）放进第 r 行第 col 列：一张占满，几张的两张一排、几排这行就高几倍；h = 一排的高。没图不动 */
    matPics(r, images, col, h) {
      const n = (images || []).length;
      if (!n) return grid;
      if (n > 1) cols[col - 1] = Math.max(cols[col - 1], PIC_COL);
      grid.height(r, Math.max(rows[r] || 0, h * Math.ceil(n / 2)));
      return grid.pictures(r, images, { col, per: n > 1 ? 2 : undefined });
    },
    get(r, c) {
      const cell = cells.get(key(r, c));
      return cell ? cell.v : null;
    },
    toJSON() {
      return {
        name, cols, hidden, rows, defaultRowHeight, print, freeze, merges, pictures,
        cells: [...cells.values()].sort((a, b) => a.r - b.r || a.c - b.c),
      };
    },
  };
  return grid;
}

module.exports = { createGrid };
