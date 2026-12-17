"use strict";
// 成本表（整个订单导出里勾「成本表」）：照原来的成本 Excel，每个货号一块——
// 左边款式（服装工厂、货号、款式图、款式号、款式），中间面料一种一行（部位、面料、成分、规格、克重、单耗、面料单价、面料成本），
// 右边车缝辅料、包装、印绣花、工费各一列（每件多少钱，全订单用到的都列出来），最后胶袋决算、纸盒决算。
// 数都来自 computeCosting 的 items，跟货号「成本」页一样。
const { createGrid } = require("./grid");

const LEFT = [["服装工厂", 12], ["货号", 13], ["款式图", 16], ["款式号", 12], ["款式", 14]];
const FABRIC = [["部位", 14], ["面料", 30], ["成分", 14], ["规格", 14], ["克重", 8], ["单耗", 9], ["面料单价", 10], ["面料成本", 10]];
const ROW_H = 30;

function buildCostSheet(items, title) {
  const others = [];
  for (const { computed } of items) {
    for (const it of computed.costing.items) if (it.kind !== "fabric" && !others.includes(it.name)) others.push(it.name);
  }
  const heads = [...LEFT, ...FABRIC, ...others.map((n) => [n || "（没填名称）", 10]), ["胶袋决算", 10], ["纸盒决算", 10]];
  const g = createGrid("成本表", { cols: heads.map(([, w]) => w), defaultRowHeight: 18, freeze: { row: 2, col: 2 }, print: null });
  g.set(1, 1, title, "c_title").height(1, 26);
  heads.forEach(([h], i) => g.set(2, i + 1, h, "c_head"));
  g.height(2, 30);
  const F = LEFT.length + 1, O = F + FABRIC.length, B = O + others.length;
  let r = 3;
  for (const { doc, computed, images = [] } of items) {
    const c = computed.costing, fab = c.items.filter((it) => it.kind === "fabric");
    const n = Math.max(1, fab.length);
    const block = (col, v, s = "c_cell") => (n > 1 ? g.merge(r, col, r + n - 1, col, v, s) : g.set(r, col, v, s));
    [doc.factory, doc.artNo, null, doc.modelNo, doc.modelName].forEach((v, i) => block(i + 1, v, i === 1 ? "c_art" : "c_cell"));
    for (let k = 0; k < n; k++) {
      const it = fab[k];
      g.height(r + k, n > 1 ? ROW_H : ROW_H * 2);
      const vals = it ? [it.part, it.name, doc.composition, doc.materials[it.i].label, doc.materials[it.i].gsm ? `${doc.materials[it.i].gsm}G` : "",
        it.use, it.prices.length === 1 ? it.prices[0] : it.prices.join("/"), it.cost] : [];
      FABRIC.forEach((_, j) => g.set(r + k, F + j, vals[j], j === 5 ? "c_use" : j >= 6 ? "c_money" : "c_cell"));
    }
    others.forEach((name, j) => {
      const list = c.items.filter((it) => it.kind !== "fabric" && it.name === name);
      block(O + j, list.length ? list.reduce((t, it) => t + it.cost, 0) : null, "c_money");
    });
    block(B, c.bagCost, "c_total");
    block(B + 1, c.boxCost, "c_total");
    if (images.length) g.pictures(r, images.slice(0, 1), { col: 3, rows: n });
    r += n;
  }
  return g;
}

module.exports = { buildCostSheet };
