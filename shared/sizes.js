"use strict";
// 标准尺码：跟 Excel「物料明细总表」AQ..BQ 共 27 列一一对应，顺序不能改（导入老表、导出总表按这个顺序认列）。
// 码型和里面的尺码可以在系统里增删（存在 settings 表），SIZE_GROUPS 只是没改过时的默认值；
// 不在这 27 个里的新尺码，导出总表时接在 BQ 后面。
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
