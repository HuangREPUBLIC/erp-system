"use strict";
// 成本表（整个订单导出里勾「成本表」）：竖着排，跟货号「成本」页一样——
// 每个货号一块：抬头一行（货号、款式号、款式、服装工厂），右边一列放款式图；
// 面料、车缝辅料、包装辅料、印绣花成本（每件）各一行合计（胶袋 / 纸盒各算各的），下面一种一行；工费不分组一种一行加粗；最后决算。
// 列：项目、部位 · 颜色、单价、单耗、单位、胶袋、纸盒（这件算不算进胶袋 / 纸盒决算，不算的写 —）。数都来自 computeCosting 的 items。
const { createGrid } = require("./grid");

const COLS = [["项目", 34], ["部位 · 颜色", 36], ["单价", 10], ["单耗", 10], ["单位", 7], ["胶袋", 11], ["纸盒", 11], ["款式图", 22]];
const PIC = COLS.length;

function buildCostSheet(items, title) {
  const g = createGrid("成本表", { cols: COLS.map(([, w]) => w), defaultRowHeight: 20, freeze: { row: 2, col: 1 }, print: null });
  g.set(1, 1, title, "c_title").height(1, 26);
  COLS.forEach(([h], i) => g.set(2, i + 1, h, "c_head"));
  g.height(2, 24);
  let r = 3;
  for (const { doc, computed, images = [] } of items) {
    const c = computed.costing, top = r;
    g.merge(r, 1, r, PIC - 1, [doc.artNo, doc.modelNo, doc.modelName, doc.factory && `服装工厂 ${doc.factory}`].filter(Boolean).join("　"), "c_art");
    g.height(r, 26);
    r++;
    const item = (it, bold) => {
      const m = doc.materials[it.i] || {};
      const sub = [it.part, it.colors.join("、"), it.fee > 0 ? `含附加费用 ${it.fee.toFixed(2)}` : ""].filter(Boolean).join(" · ");
      const price = it.prices.length === 1 ? it.prices[0] : it.prices.join("/") || null;
      [it.name || m.label || "", sub, price, it.use, m.unit || "", it.bag ? it.cost : "—", it.box ? it.cost : "—"]
        .forEach((v, j) => g.set(r, j + 1, v, (j < 2 || j === 4 ? "c_name" : j === 2 ? "c_price" : j === 3 ? "c_use" : "c_money") + (bold ? "_b" : "")));
      r++;
    };
    const group = (kind, label) => {
      const list = c.items.filter((it) => it.kind === kind);
      if (!list.length) return;
      const sum = (f) => list.reduce((t, it) => t + (it[f] ? it.cost : 0), 0);
      g.merge(r, 1, r, 5, label, "c_group").set(r, 6, sum("bag"), "c_gmoney").set(r, 7, sum("box"), "c_gmoney");
      r++;
      list.forEach((it) => item(it));
    };
    group("fabric", "面料成本（每件）");
    group("sewing", "车缝辅料成本（每件）");
    group("packing", "包装辅料成本（每件）");
    group("print", "印绣花成本（每件）");
    c.items.filter((it) => !["fabric", "sewing", "packing", "print"].includes(it.kind)).forEach((it) => item(it, true));
    g.merge(r, 1, r, 5, "决算", "c_total").set(r, 6, c.bagCost, "c_total").set(r, 7, c.boxCost, "c_total");
    r++;
    // 款式图：右边一列从抬头到决算
    g.merge(top, PIC, r - 1, PIC, null, "c_cell");
    if (images.length) g.pictures(top, images.slice(0, 1), { col: PIC, rows: r - top });
    r++; // 货号之间空一行
  }
  return g;
}

module.exports = { buildCostSheet };
