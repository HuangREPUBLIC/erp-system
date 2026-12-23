"use strict";
// 导入模板：跟老表同一个格式——「物料明细总表」一个空的货号块（各行的类别、色组、品类照原表模板标好，所有列都露出来），
// 加一张「面料表」填合同号、业务员。照着填好就能从「导入 Excel」导进来。
const ExcelJS = require("exceljs");
const { buildMasterSheet } = require("../sheets");
const { createGrid } = require("../sheets/grid");
const { colNo } = require("../sheets/common");
const { computeStyle } = require("../../shared/calc");
const { DEFAULT_PACKINGS } = require("../domain/default-packings");
const { addGridSheet, toBuffer } = require("./xlsx-writer");

const BLOCK_START = 2;
const FIRST_MATERIAL_ROW = BLOCK_START + 10;

/** 原表模板物料区（第 12–99 行）每行的 [类别, 色组, 品类] */
function templateRows() {
  const rows = [];
  for (let k = 1; k <= 4; k++) for (let i = 0; i < 7; i++) rows.push(["面料", `VAR.${k}`]);
  for (let k = 1; k <= 4; k++) rows.push(["车缝辅料", `VAR.${k}`, "主标"], ["车缝辅料", `VAR.${k}`, "尺码标"]);
  rows.push(["车缝辅料", "", "洗标+简介"]);
  for (let i = 0; i < 10; i++) for (let k = 1; k <= 4; k++) rows.push(["车缝辅料", `VAR.${k}`]);
  for (let i = 0; i < 8; i++) rows.push(["包装辅料", ""]);
  rows.push(["印绣花", ""], ["胶袋工费", ""], ["纸盒工费", ""]);
  return rows;
}

async function exportImportTemplate() {
  const doc = {
    seq: 1, category: "", artNo: "", modelNo: "", modelName: "", fabricDesc: "", factory: "", patternMaker: "", composition: "",
    sizes: [], colors: [], materials: [],
    packings: DEFAULT_PACKINGS.map((p, i) => ({ ...p, packingId: `p${i + 1}`, used: true, target: 0, qty: {} })),
  };
  const master = buildMasterSheet([{ doc, computed: computeStyle(doc) }], { template: true });
  templateRows().forEach(([kind, color, label], i) => {
    const r = FIRST_MATERIAL_ROW + i;
    master.set(r, colNo("J"), kind, "x_cell").set(r, colNo("R"), color, "x_cell").set(r, colNo("M"), label, "x_cell");
  });

  const head = createGrid("面料表", { cols: [11.81, 41.09] });
  head.set(3, 1, "合同号", "f_label").set(3, 2, null, "f_big").set(4, 1, "业务员", "f_label").set(4, 2, null, "f_big");

  const wb = new ExcelJS.Workbook();
  wb.creator = "ERP";
  const used = new Set();
  addGridSheet(wb, master, used);
  addGridSheet(wb, head, used);
  return toBuffer(wb);
}

module.exports = { exportImportTemplate, templateRows };
