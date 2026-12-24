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
  p_price: n(10, { h: "left", numFmt: `${MONEY}##` }), // 单价至少两位小数（尺码标 0.025 元照写）
  p_qty: n(10, { h: "left", numFmt: "0" }),
  p_total: n(10, { h: "left", fill: BLUE }),
  p_totalQty: n(10, { h: "left", fill: BLUE, numFmt: "0" }),
  p_totalMoney: n(10, { h: "left", fill: BLUE, numFmt: MONEY }),
  p_wrap: n(10, { h: "left", v: "top", wrap: true }),
  p_tbl: n(8, { h: "left", wrap: true, border: ALL }),
  p_tblHead: s(8, { h: "center", wrap: true, border: ALL, fill: BLUE }),
  p_clause: n(10, { h: "left", wrap: true, fill: "FFEBF1DE" }),

  // ---- 入库单、出库单（照财务的表） ----
  s_title: n(16, { h: "center" }),
  s_label: s(12, { h: "left", border: ALL }),
  s_party: s(12, { h: "center", border: ALL }),
  s_date: s(13, { h: "center", border: ALL }),
  s_head: n(12, { h: "center", border: ALL }),
  s_cell: n(11, { h: "center", wrap: true, border: ALL }),
  s_int: n(11, { h: "center", border: ALL, numFmt: "0" }),
  s_dec: n(11, { h: "center", border: ALL, numFmt: "0.00" }),
  s_money: n(11, { h: "center", border: ALL, numFmt: "#,##0.00" }),
  s_price: n(11, { h: "center", border: ALL, numFmt: "0.00##" }), // 单价至少两位小数（尺码标 0.025 元照写）
  s_total: s(13, { h: "center", border: ALL, numFmt: "#,##0.00" }),
  s_maker: n(11, { h: "center" }),

  // ---- 采购入库、采购出库台账（照用户给的参考表：黄底标题，一条一行） ----
  l_title: n(12, { h: "center", border: ALL, fill: "FFFFFF00" }),
  l_head: n(11, { h: "center", border: ALL }),
  l_cell: n(11, { h: "center", wrap: true, border: ALL }),
  l_int: n(11, { h: "center", border: ALL, numFmt: "0" }),
  l_dec: n(11, { h: "center", border: ALL, numFmt: "0.00" }),
  l_price: n(11, { h: "center", border: ALL, numFmt: "0.00##" }),
  // 冲、退库那几行（负数）红字
  ...Object.fromEntries([["cell", { wrap: true }], ["int", { numFmt: "0" }], ["dec", { numFmt: "0.00" }], ["price", { numFmt: "0.00##" }]].map(([k, extra]) => {
    const st = n(11, { h: "center", border: ALL, ...extra });
    return [`l_${k}_red`, { ...st, font: { ...st.font, color: "FFC9271D" } }];
  })),
  // 小计（蓝底）、最下面的合计（橙底）
  ...Object.fromEntries([["sub", "FFDDEBF7"], ["sum", "FFFCE4D6"]].flatMap(([tone, fill]) => [
    [`l_cell_${tone}`, n(11, { h: "center", wrap: true, border: ALL, fill })], [`l_int_${tone}`, n(11, { h: "center", border: ALL, fill, numFmt: "0" })],
    [`l_dec_${tone}`, n(11, { h: "center", border: ALL, fill, numFmt: "0.00" })], [`l_price_${tone}`, n(11, { h: "center", border: ALL, fill, numFmt: "0.00##" })],
  ])),

  // ---- 包装物料表（照用户给的「包装物料-生成表格」：黄底表头，靠左） ----
  k_title: s(14, { h: "center", v: "middle", border: ALL }),
  k_head: n(11, { h: "left", wrap: true, border: ALL, fill: "FFFFFF00" }),
  k_cell: n(11, { h: "left", wrap: true, border: ALL }),
  k_bag: n(11, { h: "left", wrap: true, border: ALL, fill: "FFDDEBF7" }), // 胶袋及纸盒使用明细：胶袋那几列
  k_box: n(11, { h: "left", wrap: true, border: ALL, fill: "FFEDEDED" }), // 纸盒那几列
  k_size: n(16, { h: "center", wrap: true, border: ALL }),
  k_shead: n(16, { h: "center", wrap: true, border: ALL, fill: "FFFFFF00" }),

  // ---- 成本表（竖着排：每个货号一块，面料、车缝辅料先合计再一种一行，包装、印绣花、工费一种一行，最后决算） ----
  c_name: n(10, { h: "left", wrap: true, border: ALL }),
  c_group: s(10, { h: "left", border: ALL, fill: "FFEDEDED" }),
  c_gmoney: s(10, { h: "center", border: ALL, numFmt: "0.00", fill: "FFEDEDED" }),
  c_price: n(10, { h: "center", border: ALL, numFmt: "0.00##" }),
  // 工费行加粗
  c_name_b: s(10, { h: "left", wrap: true, border: ALL }),
  c_price_b: s(10, { h: "center", border: ALL, numFmt: "0.00##" }),
  c_use_b: s(10, { h: "center", border: ALL, numFmt: "0.000#" }),
  c_money_b: s(10, { h: "center", border: ALL, numFmt: "0.00" }),
  c_title: s(14, { h: "left" }),
  c_head: s(10, { h: "center", wrap: true, border: ALL, fill: "FFFF0000" }),
  c_cell: n(10, { h: "center", wrap: true, border: ALL }),
  c_art: s(12, { h: "center", wrap: true, border: ALL }),
  c_money: n(10, { h: "center", border: ALL, numFmt: "0.00" }),
  c_use: n(10, { h: "center", border: ALL, numFmt: "0.000#" }),
  c_total: s(11, { h: "center", border: ALL, numFmt: "0.00", fill: "FFFFFF00" }),

  // 采购订单的订料数：取整的物料写整数，留小数的（公斤、米）写两位
  p_qty2: n(10, { h: "left", numFmt: "0.00" }),
  p_totalQty2: n(10, { h: "left", fill: BLUE, numFmt: "0.00" }),
};

module.exports = { CELL_STYLES };
