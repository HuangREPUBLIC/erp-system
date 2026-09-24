"use strict";
// 新建合同默认带的 6 种分数，顺序跟 Excel 订单表的「分数（1）…（6）」一致；导入老表也按这个顺序读。
const DEFAULT_PACKINGS = [
  { name: "意大利胶袋正配AB", code: "AB", pack: "bag", mode: "ratio" },
  { name: "意大利胶袋非正配PB", code: "PB", pack: "bag", mode: "free" },
  { name: "希腊胶袋非正配PB", code: "PB", pack: "bag", mode: "free" },
  { name: "意大利纸盒正配AS", code: "AS", pack: "box", mode: "ratio" },
  { name: "意大利纸盒非正配PS", code: "PS", pack: "box", mode: "free" },
  { name: "希腊纸盒非正配PS", code: "PS", pack: "box", mode: "free" },
];

module.exports = { DEFAULT_PACKINGS };
