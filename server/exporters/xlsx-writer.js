"use strict";
// 把表格模型（Grid）写成 exceljs 工作表：值、合并、列宽、行高、字体、边框、底色、打印设置。
const { CELL_STYLES } = require("../sheets/cell-styles");

const BAD_SHEET_CHARS = /[\\/?*[\]:]/g;

/** Excel 工作表名：不能有 \ / ? * [ ] :，最长 31 个字，同一个文件里不能重名 */
function sheetName(name, used) {
  const base = String(name).replace(BAD_SHEET_CHARS, "-").slice(0, 31) || "Sheet";
  let n = base;
  for (let i = 2; used.has(n); i++) n = `${base.slice(0, 28)}(${i})`;
  used.add(n);
  return n;
}

function toExcelStyle(def) {
  const out = {
    font: { name: def.font.name, size: def.font.size, bold: !!def.font.bold },
    alignment: { vertical: def.v || "middle", horizontal: def.h, wrapText: !!def.wrap },
  };
  if (def.border) {
    const side = (k) => (def.border[k] ? { style: def.border[k] } : undefined);
    out.border = { left: side("l"), right: side("r"), top: side("t"), bottom: side("b") };
  }
  if (def.fill) out.fill = { type: "pattern", pattern: "solid", fgColor: { argb: def.fill } };
  if (def.numFmt) out.numFmt = def.numFmt;
  return out;
}

/** 往工作簿里加一张表 */
function addGridSheet(workbook, grid, used = new Set()) {
  const g = typeof grid.toJSON === "function" ? grid.toJSON() : grid;
  const views = g.freeze ? [{ state: "frozen", xSplit: g.freeze.col, ySplit: g.freeze.row }] : [];
  const ws = workbook.addWorksheet(sheetName(g.name, used), {
    views,
    properties: { defaultRowHeight: g.defaultRowHeight },
    pageSetup: g.print
      ? {
          paperSize: g.print.paperSize, orientation: g.print.orientation, horizontalCentered: true,
          fitToPage: !!g.print.fitToPage, fitToWidth: 1, fitToHeight: 0,
          margins: { ...g.print.margins, header: 0.1, footer: 0.1 },
        }
      : undefined,
  });
  const hidden = new Set(g.hidden);
  ws.columns = g.cols.map((width, i) => ({ width, hidden: hidden.has(i + 1) }));
  for (const [r, h] of Object.entries(g.rows)) ws.getRow(Number(r)).height = h;

  const styleCache = {};
  for (const cell of g.cells) {
    const target = ws.getCell(cell.r, cell.c);
    if (cell.v !== null && cell.v !== undefined) target.value = cell.v;
    if (cell.s) {
      // 同一种样式所有格子共用一个对象（大合同几十万格，每格复制一份会多吃几百 MB）
      target.style = styleCache[cell.s] = styleCache[cell.s] || toExcelStyle(CELL_STYLES[cell.s]);
    }
  }
  for (const [r1, c1, r2, c2] of g.merges) ws.mergeCells(r1, c1, r2, c2);
  return ws;
}

module.exports = { addGridSheet };
