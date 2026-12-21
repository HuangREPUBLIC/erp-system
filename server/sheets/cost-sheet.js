"use strict";
// 成本表（整个订单导出里勾「成本表」）：竖着排，跟货号「成本」页一样——
// 每个货号一块：抬头一行（货号、款式号、款式、服装工厂），下面一整行放款式图（放大，A4 竖版上看得清）；
// 面料、车缝辅料、包装辅料、印绣花成本（每件）各一行合计（胶袋 / 纸盒各算各的，面料两边一样的合成一格），下面一种一行；工费不分组一种一行加粗；最后预算、决算。
// 列：项目、部位 · 颜色、单价、单耗、单位、胶袋、纸盒（这件算不算进胶袋 / 纸盒决算，不算的写 —）。数都来自 computeCosting 的 items。
const { createGrid } = require("./grid");

const COLS = [["项目", 30], ["部位 · 颜色", 34], ["单价", 9], ["单耗", 9], ["单位", 6], ["胶袋", 10], ["纸盒", 10]];
const LAST = COLS.length;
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
      [it.name || m.label || "", sub, price, it.use, m.unit || ""]
        .forEach((v, j) => g.set(r, j + 1, v, (j < 2 || j === 4 ? "c_name" : j === 2 ? "c_price" : "c_use") + (bold ? "_b" : "")));
      bagBox(r, it.bag ? it.cost : "—", it.box ? it.cost : "—", `c_money${bold ? "_b" : ""}`, it.kind === "fabric");
      r++;
    };
    // 只有面料（胶袋、纸盒都算、数一样）合成一格；车缝辅料等照样胶袋、纸盒各写一格
    const bagBox = (row, bag, box, style, merge) => {
      if (merge && typeof bag === "number" && typeof box === "number" && Math.abs(bag - box) < 0.005) g.merge(row, 6, row, 7, bag, style);
      else g.set(row, 6, bag, style).set(row, 7, box, style);
    };
    const group = (kind, label) => {
      const list = c.items.filter((it) => it.kind === kind);
      if (!list.length) return;
      const sum = (f) => list.reduce((t, it) => t + (it[f] ? it.cost : 0), 0);
      g.merge(r, 1, r, 5, label, "c_group");
      bagBox(r, sum("bag"), sum("box"), "c_gmoney", kind === "fabric");
      r++;
      list.forEach((it) => item(it));
    };
    group("fabric", "面料成本（每件）");
    group("sewing", "车缝辅料成本（每件）");
    group("packing", "包装辅料成本（每件）");
    group("print", "印绣花成本（每件）");
    c.items.filter((it) => !["fabric", "sewing", "packing", "print"].includes(it.kind)).forEach((it) => item(it, true));
    g.merge(r, 1, r, 5, "预算", "c_group").set(r, 6, c.bagBudget, "c_gmoney").set(r, 7, c.boxBudget, "c_gmoney");
    r++;
    g.merge(r, 1, r, 5, "决算", "c_total").set(r, 6, c.bagCost, "c_total").set(r, 7, c.boxCost, "c_total");
    r++;
    r++; // 货号之间空一行
  }
  return g;
}

module.exports = { buildCostSheet };
