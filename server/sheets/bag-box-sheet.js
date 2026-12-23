"use strict";
// 胶袋及纸盒使用明细表：照用户给的「胶袋及纸盒使用明细表-生成表格」，一个货号一行，发给服装工厂看用哪种胶袋、纸盒。
// 胶袋那几列浅蓝、纸盒那几列浅灰绿；素白防潮纸：有这项采购的写「使用详见附页」（附页 = 包装物料里的「素白防潮纸」），没有的打 X。
const { createGrid } = require("./grid");
const { titled, sheetOf, nameOf, sizeOf } = require("./packing-sheet");

const HEAD = ["业务员", "排产工厂", "类别", "货号", "款式号", "款式", "面料描述", "胶袋总数", "胶袋供应商", "胶袋式样", "胶袋尺寸", "胶袋背板尺寸",
  "纸盒总数", "盒盖颜色图", "盒盖颜色", "盒盖尺寸", "纸盒背板尺寸", "印字拷贝纸尺寸", "素白防潮纸", "塑料夹子"];
const COLS = [7.4, 9.4, 17.1, 8.6, 9.5, 10.9, 12.5, 9.4, 11.5, 24.4, 11.3, 13.8, 9.4, 11.5, 11.5, 12, 13.8, 16, 16, 9.4];
const PIC = 14;
const PRINT = { orientation: "landscape", paperSize: 9, fitToPage: true, margins: { left: 0.2, right: 0.2, top: 0.79, bottom: 0.2 }, titleRows: "1:2" };
const styleOf = (c) => (c < 8 ? "k_cell" : c < 13 ? "k_bag" : "k_box");
const uniq = (list) => [...new Set(list.filter((v) => v !== null && v !== undefined && v !== ""))].join("、");

/** items = 各货号的 context；一个货号都没有胶袋、纸盒就不出 */
function buildBagBoxSheet(items, pre) {
  const g = createGrid("胶袋及纸盒使用明细表", { cols: COLS, defaultRowHeight: 25, print: PRINT, freeze: { row: 2, col: 0 } });
  g.title = "胶袋及纸盒使用";
  HEAD.forEach((h, i) => g.set(2, i + 1, h, styleOf(i + 1)));
  g.height(2, 25);
  let r = 3;
  for (const { contract, doc, computed, materialImages = {} } of items) {
    const packs = doc.materials.map((m, i) => ({ m, lines: m.lines, calc: computed.materials[i].lines })).filter(({ m }) => m.kind === "packing");
    const of = (sheet) => packs.filter(({ m }) => sheetOf(m.label) === sheet);
    // 按尺码订的：每码规格写全（S 30*40cm）；没填规格的照名称、部位里的尺寸
    const specs = (m) => (m.bySize ? doc.sizes.filter((s) => (m.sizeSpecs || {})[s]).map((s) => `${s} ${m.sizeSpecs[s]}${m.sizeSpecUnit || ""}`) : []);
    const sizes = (sheet) => uniq(of(sheet).flatMap(({ m, lines }) => (specs(m).length ? specs(m) : lines.map((l) => sizeOf({ ...m, part: l.part || m.part })))));
    const bags = of("胶袋"), boxes = of("纸盒");
    if (!bags.length && !boxes.length) continue;
    const moist = of("素白防潮纸").some(({ calc }) => calc.some((c) => c.orderMat > 0));
    const vals = [doc.salesperson || (contract && contract.salesperson), doc.factory, doc.category, doc.artNo, doc.modelNo, doc.modelName, doc.fabricDesc,
      computed.basis.bag.order, uniq(bags.map(({ m }) => m.supplier)), uniq(bags.map(({ m }) => nameOf(m, "胶袋"))), sizes("胶袋"), sizes("胶袋靠背板"),
      computed.basis.box.order, null, uniq(boxes.flatMap(({ lines }) => lines.map((l) => l.color))), sizes("纸盒"), sizes("纸盒靠背板"), sizes("纸盒印字拷贝纸"),
      moist ? "使用详见附页" : "X", uniq(packs.filter(({ m }) => /夹子/.test(`${m.label}${m.name}`)).map(({ m }) => m.netUse))];
    vals.forEach((v, i) => g.set(r, i + 1, v, styleOf(i + 1)));
    const pic = boxes.map(({ m }) => materialImages[m.id]).find(Boolean);
    if (pic) g.pictures(r, [pic], { col: PIC });
    g.height(r, pic ? 50 : 36); // 36 = 放得下折成两行的字
    r++;
  }
  return r > 3 ? titled(g, pre) : null;
}

module.exports = { buildBagBoxSheet };
