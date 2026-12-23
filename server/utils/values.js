"use strict";
// 采购、库存、货号、单据都要用的小工具：中文排序、去空格、两位小数、日期、几个名字连起来。

// 排序器只建一次：localeCompare 每比一次都重建，整个订单导出光排序就要半秒
const collator = new Intl.Collator("zh-CN", { numeric: true });
/** 中文 A-Z，里面的数字按大小（ML2 排在 ML10 前面） */
const zh = (a, b) => collator.compare(String(a || ""), String(b || ""));
const norm = (v) => String(v == null ? "" : v).trim();
/** 两位小数；先去掉浮点误差，免得 14.495 变成 14.49 */
const round2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 北京时间
/** 几个业务员、工厂：去重、去空，用「、」连 */
const names = (list) => [...new Set(list.filter(Boolean))].join("、");
/** 物料行在页面和接口里的标识：物料 id + 色组号（不分色组的物料色组号为空） */
const lineKey = (materialId, colorIdx) => `${materialId}:${colorIdx == null ? "" : colorIdx}`;

module.exports = { zh, norm, round2, DATE_RE, today, names, lineKey };
