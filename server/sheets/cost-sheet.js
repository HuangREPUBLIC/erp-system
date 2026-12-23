"use strict";
// 成本表（整个订单导出里勾「成本表」）：竖着排，跟货号「成本」页一样——
// 每个货号一块：抬头一行（货号、款式号、款式、服装工厂），下面一整行放款式图（放大，A4 竖版上看得清）；
// 面料、车缝辅料、包装辅料、印绣花成本（每件）各一行合计（胶袋 / 纸盒各算各的），下面一种一行（面料每个色组一行，前面标 VAR.几，车缝辅料单价不一样拆开的也标）；工费不分组一种一行加粗；最后一行合计。
// 列：项目、部位 · 颜色、单价、单耗、单位、胶袋预算 / 决算、纸盒预算 / 决算（这件不算进胶袋 / 纸盒的写 —）。数都来自 computeCosting 的 items。
const { createGrid } = require("./grid");

const COLS = [["项目", 30], ["部位 · 颜色", 34], ["单价", 9], ["单耗", 9], ["单位", 6], ["胶袋预算", 9], ["胶袋决算", 9], ["纸盒预算", 9], ["纸盒决算", 9]];
const LAST = COLS.length;
/** 后四列：[算不算进这种包装, 预算 / 决算] */
const COST_COLS = [["bag", "budget"], ["bag", "cost"], ["box", "budget"], ["box", "cost"]];
const PIC_H = 230; // 款式图那一行的高（磅）

function buildCostSheet(items, title) {
  const g = createGrid("成本表", { cols: COLS.map(([, w]) => w), defaultRowHeight: 20, freeze: { row: 2, col: 1 } }); // 默认 A4 竖版、一页宽
  g.set(1, 1, title, "c_title").height(1, 26);
  COLS.forEach(([h], i) => g.set(2, i + 1, h, "c_head"));
  g.height(2, 24);
  let r = 3;
  for (const { doc, computed, images = [] } of items) {
    const c = computed.costing;
    g.merge(r, 1, r, LAST, [doc.artNo, doc.modelNo, doc.modelName, doc.factory && `服装工厂 ${doc.factory}`].filter(Boolean).join("　"), "c_art");
    g.height(r, 26);
    r++;
    if (images.length) { // 款式图一整行，几张就横着平分
      g.merge(r, 1, r, LAST, null, "c_cell").height(r, PIC_H).pictures(r, images.slice(0, 3), { col: 1, span: LAST });
      r++;
    }
    const item = (it, bold) => {
      const m = doc.materials[it.i] || {};
      const sub = [it.part, it.colors.join("、"), it.fee > 0 && it.kind !== "fabric" ? `含附加费用 ${it.fee.toFixed(2)}` : ""].filter(Boolean).join(" · ");
      const price = it.prices.length === 1 ? it.prices[0] : it.prices.join("/") || null;
      const name = [it.vars.map((v) => `VAR.${v}`).join("、"), it.name || m.label].filter(Boolean).join(" ");
      [name, sub, price, it.use, m.unit || ""]
        .forEach((v, j) => g.set(r, j + 1, v, (j < 2 || j === 4 ? "c_name" : j === 2 ? "c_price" : "c_use") + (bold ? "_b" : "")));
      COST_COLS.forEach(([f, k], j) => g.set(r, 6 + j, it[f] ? it[k] : "—", `c_money${bold ? "_b" : ""}`));
      r++;
    };
    const group = (kind, label) => {
      const list = c.items.filter((it) => it.kind === kind);
      if (!list.length) return;
      g.merge(r, 1, r, 5, label, "c_group");
      COST_COLS.forEach(([f, k], j) => g.set(r, 6 + j, list.reduce((t, it) => t + (it[f] ? it[k] : 0), 0), "c_gmoney"));
      r++;
      list.forEach((it) => item(it));
    };
    group("fabric", "面料成本（每件）");
    group("sewing", "车缝辅料成本（每件）");
    group("packing", "包装辅料成本（每件）");
    group("print", "印绣花成本（每件）");
    c.items.filter((it) => !["fabric", "sewing", "packing", "print"].includes(it.kind)).forEach((it) => item(it, true));
    g.merge(r, 1, r, 5, "合计", "c_total");
    [c.bagBudget, c.bagCost, c.boxBudget, c.boxCost].forEach((v, j) => g.set(r, 6 + j, v, "c_total"));
    r++;
    r++; // 货号之间空一行
  }
  return g;
}

module.exports = { buildCostSheet };
