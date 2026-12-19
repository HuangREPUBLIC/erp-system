"use strict";
// 把表格模型（Grid）写成 exceljs 工作表：值、合并、列宽、行高、字体、边框、底色、打印设置、图片。
const ExcelJS = require("exceljs");
const { CELL_STYLES } = require("../sheets/cell-styles");

const BAD_SHEET_CHARS = /[\\/?*[\]:]/g;
const EMU = 9525;          // 每像素的 EMU（Excel 图片定位的单位）
const PX_PER_CHAR = 7;     // 列宽 1 个字符 ≈ 7 像素（Excel 默认字体）
const PX_PER_PT = 96 / 72;
const PICS_PER_ROW = 3;
const PAD = 8;

/**
 * 一行图片：整张表宽分成 3 格，每张图按原比例缩到格子里、居中。
 * 用「左上角在哪一格 + 格内偏移」定位（oneCellAnchor），图片不跟着单元格拉伸。
 */
function placePictures(workbook, ws, g, loadImage) {
  const hidden = new Set(g.hidden);
  const colPx = g.cols.map((w, i) => (hidden.has(i + 1) ? 0 : w * PX_PER_CHAR));
  const sheetW = colPx.reduce((a, b) => a + b, 0);
  const slotW = sheetW / PICS_PER_ROW;
  const anchorX = (x) => {
    let left = 0;
    for (let c = 0; c < colPx.length; c++) {
      if (x < left + colPx[c]) return { nativeCol: c, nativeColOff: Math.round((x - left) * EMU) };
      left += colPx[c];
    }
    return { nativeCol: colPx.length - 1, nativeColOff: 0 };
  };
  for (const { r, images, c, n = 1, span = 1 } of g.pictures || []) {
    // 给了 c：放在第 c 列起 span 列、从 r 起 n 行那一片里，几张图横着平分；没给：整行分 3 格
    let rowH = 0;
    for (let k = 0; k < n; k++) rowH += (g.rows[r + k] || g.defaultRowHeight) * PX_PER_PT;
    const x0 = c ? colPx.slice(0, c - 1).reduce((a, b) => a + b, 0) : 0;
    const sw = c ? colPx.slice(c - 1, c - 1 + span).reduce((t, w) => t + w, 0) / images.length : slotW;
    images.forEach((img, i) => {
      // 同一张图（唛头表的两个标志、同一张款式图）整个文件只存一份，不然 205 个货号就存 205 份
      const media = (workbook._erpMedia ||= new Map());
      if (!media.has(img.id)) { const data = loadImage(img.id); media.set(img.id, data ? workbook.addImage({ buffer: data, extension: "jpeg" }) : null); }
      const imageId = media.get(img.id);
      if (imageId === null) return;
      const scale = Math.min((sw - 2 * PAD) / img.width, (rowH - 2 * PAD) / img.height);
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      ws.addImage(imageId, {
        tl: { ...anchorX(x0 + i * sw + (sw - w) / 2), nativeRow: r - 1, nativeRowOff: Math.round(((rowH - h) / 2) * EMU) },
        ext: { width: w, height: h },
        editAs: "oneCell",
      });
    });
  }
}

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

/** 往工作簿里加一张表；loadImage(id) → 图片字节（表里有款式图时用） */
function addGridSheet(workbook, grid, used = new Set(), loadImage = () => null) {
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
          ...(g.print.titleRows ? { printTitlesRow: g.print.titleRows } : {}), // 每页都印表头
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
  placePictures(workbook, ws, g, loadImage);
  return ws;
}

/** 几张表格模型 → xlsx Buffer（货号业务资料、整个订单、采购订单、入库单、出库单、台账都走这里） */
async function writeGrids(grids, loadImage) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  const used = new Set();
  for (const g of grids) addGridSheet(wb, g, used, loadImage);
  return wb.xlsx.writeBuffer();
}

module.exports = { addGridSheet, writeGrids };
