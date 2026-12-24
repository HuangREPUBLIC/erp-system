"use strict";
// 把表格模型（Grid）写成 exceljs 工作表：值、合并、列宽、行高、字体、边框、底色、打印设置、图片。
const { createHash } = require("node:crypto");
const ExcelJS = require("exceljs");
const { ZipWriter } = require("./zip");
const { CELL_STYLES } = require("../sheets/cell-styles");
const { wrapLines } = require("../sheets/common");

require("exceljs/lib/utils/zip-stream").ZipWriter = ZipWriter; // 写文件时才取，换掉就用我们的

const BAD_SHEET_CHARS = /[\\/?*[\]:']/g; // 单引号开头 exceljs 报错，夹在中间 Excel 说文件坏了
const EMU = 9525;          // 每像素的 EMU（Excel 图片定位的单位）
const PX_PER_CHAR = 7;     // 列宽 1 个字符 ≈ 7 像素（Excel 默认字体）
const PX_PER_PT = 96 / 72;
const PAD = 8;

/**
 * 每一行的行高（磅）。没写行高的行，WPS / Excel 打开时按字号自己缩，图片跟着被压扁、跟预览不一样，所以每行都要写死；
 * 折行的字放不下就按折几行撑高（写死以后软件不会再自己撑）。
 */
function rowHeights(g) {
  const hidden = new Set(g.hidden);
  const widthOf = (c1, c2) => { let w = 0; for (let c = c1; c <= c2; c++) if (!hidden.has(c)) w += g.cols[c - 1] || 0; return w; };
  const merged = new Map(g.merges.map((m) => [`${m[0]},${m[1]}`, m]));
  const last = [...g.cells.map((c) => c.r), ...g.merges.map((m) => m[2])].reduce((a, b) => Math.max(a, b), 0);
  const out = Array.from({ length: last + 1 }, (_, r) => g.rows[r] || g.defaultRowHeight);
  for (const { r, c, v, s } of g.cells) {
    const def = s && CELL_STYLES[s];
    if (!def || !def.wrap || typeof v !== "string" || !v) continue;
    const m = merged.get(`${r},${c}`);
    if (m && m[2] > r) continue; // 跨几行的格子不按一行撑
    const w = widthOf(c, m ? m[3] : c), size = def.font.size;
    if (w) out[r] = Math.max(out[r], v.split("\n").reduce((n, line) => n + wrapLines(line, w, size), 0) * size * 1.35);
  }
  return out;
}

/**
 * 图片放在第 c 列起 span 列、从 r 起 n 行那一片里：几张图横着平分（per 张一排，多了往下排），每张按原比例缩到格子里、居中。
 * 用「左上角在哪一格 + 格内偏移」定位（oneCellAnchor），图片不跟着单元格拉伸。
 */
function placePictures(workbook, ws, g, heights, loadImage) {
  const hidden = new Set(g.hidden);
  const colPx = g.cols.map((w, i) => (hidden.has(i + 1) ? 0 : w * PX_PER_CHAR));
  const rowPx = (r) => (heights[r] || g.defaultRowHeight) * PX_PER_PT;
  const anchorX = (x) => {
    let left = 0;
    for (let c = 0; c < colPx.length; c++) {
      if (x < left + colPx[c]) return { nativeCol: c, nativeColOff: Math.round((x - left) * EMU) };
      left += colPx[c];
    }
    return { nativeCol: colPx.length - 1, nativeColOff: 0 };
  };
  // 格内偏移不能超过那一行的高，超了 Excel 会把图往上挪：落在第几行就从那行算
  const anchorY = (r, y) => {
    while (y >= rowPx(r)) y -= rowPx(r++);
    return { nativeRow: r - 1, nativeRowOff: Math.round(y * EMU) };
  };
  for (const { r, images, c, n, span, per: wrap } of g.pictures || []) {
    const per = wrap || images.length;
    let rowH = 0;
    for (let k = 0; k < n; k++) rowH += rowPx(r + k);
    const x0 = colPx.slice(0, c - 1).reduce((a, b) => a + b, 0);
    const sw = colPx.slice(c - 1, c - 1 + span).reduce((t, w) => t + w, 0) / per, sh = rowH / Math.ceil(images.length / per);
    images.forEach((img, i) => {
      // 内容一样的图（唛头表的标志、好多货号用的同一个洗标）整个文件只存一份，不然 205 个货号就存 205 份；一格放几张的只有指甲大，用小图
      const media = (workbook._erpMedia ||= new Map());
      const key = `${img.id}${wrap ? ":small" : ""}`;
      if (!media.has(key)) {
        const data = loadImage(img.id, !!wrap), hash = data && createHash("sha1").update(data).digest("hex");
        if (hash && !media.has(hash)) media.set(hash, workbook.addImage({ buffer: data, extension: "jpeg" }));
        media.set(key, hash ? media.get(hash) : null);
      }
      const imageId = media.get(key);
      if (imageId === null) return;
      const scale = Math.min((sw - 2 * PAD) / img.width, (sh - 2 * PAD) / img.height);
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      // exceljs 的毛病：同一张图连着放两次，会拿错编号、放成别的图。编号包成对象，它就不当成是同一张
      ws.addImage(Object(imageId), {
        tl: { ...anchorX(x0 + (i % per) * sw + (sw - w) / 2), ...anchorY(r, Math.floor(i / per) * sh + (sh - h) / 2) },
        ext: { width: w, height: h },
        editAs: "oneCell",
      });
    });
  }
}

/** Excel 工作表名：不能有 \ / ? * [ ] :，最长 31 个字，同一个文件里不能重名（不分大小写：YKK、ykk 算重） */
function sheetName(name, used) {
  const base = String(name).replace(BAD_SHEET_CHARS, "-").slice(0, 31) || "Sheet";
  let n = base;
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 28)}(${i})`;
  used.add(n.toLowerCase());
  return n;
}

function toExcelStyle(def) {
  const out = {
    font: { name: def.font.name, size: def.font.size, bold: !!def.font.bold, ...(def.font.color ? { color: { argb: def.font.color } } : {}) },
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

/** 往工作簿里加一张表；loadImage(id, small) → 图片字节（small：要小图） */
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
  // exceljs 把宽 9 当默认、不写进文件，WPS / 别的电脑就按自己的默认宽开，列宽走样：挪一点点让它写出来
  ws.columns = g.cols.map((width, i) => ({ width: width === 9 ? 9.01 : width, hidden: hidden.has(i + 1) }));
  const heights = rowHeights(g);
  for (let r = 1; r < heights.length; r++) ws.getRow(r).height = heights[r];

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
  placePictures(workbook, ws, g, heights, loadImage);
  return ws;
}

/** 几张表格模型 → xlsx Buffer（货号业务资料、整个订单、采购订单、入库单、出库单、台账都走这里） */
async function writeGrids(grids, loadImage) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  const used = new Set();
  for (const g of grids) addGridSheet(wb, g, used, loadImage);
  return toBuffer(wb);
}

/** 工作簿 → Buffer（exceljs 自己的 writeBuffer 要把整个文件多抄两遍，大订单多吃一两百 MB） */
async function toBuffer(wb) {
  let out;
  await wb.xlsx.write({ end: (buf) => { out = buf; } });
  return out;
}

module.exports = { addGridSheet, writeGrids, toBuffer };
