"use strict";
// 单元格样式表：导出 Excel 和网页预览共用同一份，照 FW2728 原表的字号、对齐、边框。
// 字体统一用微软雅黑：Windows、Mac 版 Office、WPS 都自带，工厂电脑打开不会被换成别的字体。
// 边框写法 { l, r, t, b }，值是 "thin" 或 "double"。

const YH = "微软雅黑";
const ALL = { l: "thin", r: "thin", t: "thin", b: "thin" };
const ALL_END = { l: "thin", r: "thin", t: "thin", b: "double" }; // 面料表每个色组最后一行下面是双线

const s = (size, extra = {}) => ({ font: { name: YH, size, bold: true }, v: "middle", ...extra });
const n = (size, extra = {}) => ({ font: { name: YH, size, bold: false }, v: "middle", ...extra }); // 不加粗
const BLUE = "FFDCE6F1"; // 采购合同表头、合计行的浅蓝底
const MONEY = '"¥"#,##0.00';

const CELL_STYLES = {
  // ---- 面料表 ----
  f_title: s(10, { h: "center", wrap: true }),
  f_label: s(10, { wrap: true, border: ALL }),
  f_big: s(18, { h: "center", wrap: true, border: ALL }),
  f_huge: s(20, { h: "center", wrap: true, border: ALL }),
  f_mid: s(14, { h: "center", wrap: true, border: { l: "thin", r: "thin", b: "thin" } }),
  f_section: s(10, { h: "center", wrap: true, border: ALL }),
  f_td: s(10, { h: "center", wrap: true, border: ALL }),
  f_tdEnd: s(10, { h: "center", wrap: true, border: ALL_END }),
  f_td3: s(10, { h: "center", wrap: true, border: ALL, numFmt: "0.000_ " }),
  f_td3End: s(10, { h: "center", wrap: true, border: ALL_END, numFmt: "0.000_ " }),
  f_printLabel: s(10, { wrap: true, border: ALL }),
  f_print: s(16, { h: "center", wrap: true, border: ALL }),

  // ---- 订单表 ----
  o_titleR: s(18, { h: "right" }),
  o_title: s(18),
  o_sec: s(18),
  o_secC: s(18, { h: "center" }),
  o_a: s(10, { h: "right", border: ALL }),
  o_b: s(10, { h: "left", border: ALL }),
  o_cell: s(10, { h: "center", border: ALL }),

  // ---- 唛头表 ----
  m_title: s(12, { h: "center" }),
  m_head: s(14, { h: "left" }),
  m_text: s(12),
  m_left: s(12, { h: "left" }),
  m_right: s(12, { h: "right" }),
  m_center: s(12, { h: "center" }),
  m_box: s(12, { h: "center", border: ALL }),
  m_varL: s(12, { border: { l: "thin", t: "thin", b: "thin" } }),
  m_varR: s(12, { h: "left", border: { r: "thin", t: "thin", b: "thin" } }),

  // ---- 物料明细总表 ----
  x_head: { font: { name: YH, size: 11, bold: true }, v: "middle", border: ALL },
  x_cell: { font: { name: YH, size: 11 }, v: "middle", border: ALL },
  x_first: { font: { name: YH, size: 11 }, v: "middle", border: ALL, fill: "FF92D050" }, // 每个货号第一行标绿
  x_cost: { font: { name: YH, size: 11 }, v: "middle", border: ALL, fill: "FF00B0F0", numFmt: "0.00_);[Red]\\(0.00\\)" }, // 决算行标蓝

  // ---- 采购合同（照公司面料采购订单模板，正文不加粗） ----
  p_title: n(12, { h: "center" }),
  p_text: n(10, { h: "left" }),
  p_textR: n(10, { h: "right" }),
  p_no: n(10, { h: "left", border: { b: "thin" } }),
  p_bold: s(11, { h: "left" }),
  p_head: n(10, { h: "left", fill: BLUE }),
  p_cell: n(10, { h: "left" }),
  p_cellWrap: n(10, { h: "left", wrap: true }),
  p_money: n(10, { h: "left", numFmt: MONEY }),
  p_qty: n(10, { h: "left", numFmt: "0" }),
  p_total: n(10, { h: "left", fill: BLUE }),
  p_totalQty: n(10, { h: "left", fill: BLUE, numFmt: "0" }),
  p_totalMoney: n(10, { h: "left", fill: BLUE, numFmt: MONEY }),
  p_wrap: n(10, { h: "left", v: "top", wrap: true }),
  p_tbl: n(8, { h: "left", wrap: true, border: ALL }),
  p_tblHead: s(8, { h: "center", wrap: true, border: ALL, fill: BLUE }),
  p_clause: n(10, { h: "left", wrap: true, fill: "FFEBF1DE" }),
};

module.exports = { CELL_STYLES };
