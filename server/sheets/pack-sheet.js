"use strict";
// 按分数订的料（外箱贴、条形码）附在采购合同后面的「XX订货明细」：照纸面那两张。
// 外箱贴：一个货号一行，AB / PB / AS / PS 各一列 + 合计；条形码：货号 × 色组 × 后缀一行，每码一列 + 合计。A4 横版。
const { createGrid } = require("./grid");
const { SIZES } = require("../../shared/sizes");

const CODES = [["AB", "胶袋正配"], ["PB", "胶袋非正配"], ["AS", "纸盒正配"], ["PS", "纸盒非正配"]];
const STYLE_HEAD = ["业务员", "类别", "货号", "款式号", "款式", "面料描述", "排产工厂"];
const STYLE_COLS = [8, 14, 10, 12, 14, 12, 12];
const PRINT = { orientation: "landscape", paperSize: 9, fitToPage: true, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4 }, titleRows: "1:1" };
const styleCells = (st) => [st.salesperson, st.category, st.artNo, st.modelNo, st.modelName, st.fabricDesc, st.factory];
const sum = (list) => Math.round(list.reduce((t, v) => t + (Number(v) || 0), 0) * 100) / 100;

/** pack = { name: 物料名称, list: [packDetail…] }（一张采购合同里这种料的各货号） */
function buildPackSheet({ name, list }) {
  const sized = list.some((x) => x.rows);
  const sizes = sized ? (() => { const all = [...new Set(list.flatMap((x) => x.sizes || []))]; return [...SIZES.filter((s) => all.includes(s)), ...all.filter((s) => !SIZES.includes(s))]; })() : [];
  // 后缀列：AB、PB、AS、PS 固定在前（都列，没有的是 0），别的后缀、没填后缀的「其他」接在后面
  const seen = new Set(list.flatMap((x) => Object.keys(x.byCode || {})));
  const codes = [...CODES, ...[...seen].filter((c) => !CODES.some(([k]) => k === c)).map((c) => [c, ""])];
  const head = sized ? [...STYLE_HEAD, "色组", "颜色", "后缀", ...sizes, "合计"]
    : [...STYLE_HEAD, ...codes.map(([c, w]) => (w ? `${w}${list[0].label || "箱贴"}/${c}` : c)), "合计"];
  const cols = sized ? [...STYLE_COLS, 8, 16, 6, ...sizes.map(() => 6), 8] : [...STYLE_COLS, ...codes.map(() => 12), 9];
  const g = createGrid(`${name}订货明细`, { cols, defaultRowHeight: 18, print: PRINT, freeze: { row: 1, col: 0 } });
  head.forEach((h, i) => g.set(1, i + 1, h, "f_label"));
  g.height(1, 30);
  let r = 2;
  const totals = new Array(head.length).fill(null);
  const put = (vals) => {
    vals.forEach((v, i) => {
      g.set(r, i + 1, v, "f_label");
      if (i >= STYLE_HEAD.length + (sized ? 3 : 0) && typeof v === "number") totals[i] = sum([totals[i], v]);
    });
    r++;
  };
  for (const x of list) {
    if (sized) {
      for (const row of x.rows) {
        const qs = sizes.map((s) => (s in row.sizes ? row.sizes[s] : null));
        put([...styleCells(x.style), `VAR.${row.colorIdx}`, row.color, row.code, ...qs, sum(qs)]);
      }
    } else {
      const qs = codes.map(([c]) => x.byCode[c] || 0);
      put([...styleCells(x.style), ...qs, sum(qs)]);
    }
  }
  g.set(r, 1, "合计", "f_label");
  for (let c = 2; c <= head.length; c++) g.set(r, c, totals[c - 1], "f_label");
  return g;
}

module.exports = { buildPackSheet };
