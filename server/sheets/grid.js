"use strict";
// 表格模型：一张表的单元格、合并格、列宽、隐藏列、行高、打印设置、图片。
// 三张表先排成这个模型，导出时写成 xlsx，网页预览时渲染成 HTML 表格，两边版式完全一样。

const PORTRAIT_A4 = { orientation: "portrait", paperSize: 9, fitToPage: true, margins: { left: 0.16, right: 0.16, top: 0.21, bottom: 0.21 } };

function createGrid(name, { cols, defaultRowHeight = 18, print = PORTRAIT_A4, freeze = null } = {}) {
  const cells = new Map();
  const hidden = []; // 列号（1 起）：没用到的尺码列、只给公式用的标记列，照原表藏起来
  const rows = {};
  const merges = [];
  const pictures = []; // [{ r, images: [{ id, width, height }] }]：一行横着摆几张图（款式图）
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
    /** 第 r 行横着摆几张图，铺满整张表的宽度、按原比例缩放（导出和网页预览各自排）；
     *  给了 at = { col, rows } 就只放进第 col 列、从 r 起 rows 行那一格（成本表的款式图） */
    pictures(r, images, at) {
      pictures.push(at ? { r, images, c: at.col, n: at.rows || 1, span: at.span || 1 } : { r, images });
      return grid;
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
