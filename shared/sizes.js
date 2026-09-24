"use strict";
// 尺码表：跟 Excel「物料明细总表」AQ..BQ 共 27 列一一对应，顺序不能改（导出总表按这个顺序写列）。
// 前后端共用：Node 里 require，浏览器里挂在 window.ERP_SIZES。
(function () {
  const SIZES = [
    "3", "4", "5", "6/7", "8/9", "10", "12", "14",
    "42\\S", "44\\M", "46\\L", "48\\XL", "50\\2XL", "52\\3XL",
    "XS/S", "M/L", "XXS", "XS", "S", "M", "L", "XL", "XXL",
    "S+", "M+", "L+", "XL+",
  ];
  // 码型：录入时先选码型再点尺码（原表「类别」写的就是码型，比如「女成人普码」）。每个尺码只属于一个码型
  const SIZE_GROUPS = [
    { name: "普码", sizes: ["XXS", "XS", "S", "M", "L", "XL", "XXL"] },
    { name: "童码", sizes: ["3", "4", "5", "6/7", "8/9", "10", "12", "14"] },
    { name: "意码", sizes: ["42\\S", "44\\M", "46\\L", "48\\XL", "50\\2XL", "52\\3XL"] },
    { name: "合码", sizes: ["XS/S", "M/L"] },
    { name: "加大码", sizes: ["S+", "M+", "L+", "XL+"] },
  ];
  // 总表里第一个尺码（AQ）所在的列号
  const FIRST_SIZE_COLUMN = 43;

  /** 按标准顺序排好，并去掉不认识的尺码 */
  const sortSizes = (list) => SIZES.filter((s) => (list || []).includes(s));

  const api = { SIZES, SIZE_GROUPS, FIRST_SIZE_COLUMN, sortSizes };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.ERP_SIZES = api;
})();
