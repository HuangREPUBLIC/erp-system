"use strict";
// 面料表（面料单耗及订单配比）：发给工厂的面料明细，版式照 FW2728 的「2-货号-面料表」；最下面加一块款式图（一行 3 张）。
const { createGrid } = require("./grid");
const { COMPANY, spaced, modelTitle, linesOf } = require("./common");

const COLS = [11.81, 41.09, 9.09, 26.63, 31.76, 8.64, 9, 8.64, 8.64, 9];
const HEADERS = ["配色", "部位", "色组", "物料", "颜色", "有效门幅", "面料克重", "公司单耗", "确认单耗", "单位"];
const ROWS_PER_BLOCK = 5; // 每个色组至少 5 行
const PICS_PER_ROW = 3;
const PIC_ROW_HEIGHT = 200; // 磅，约 267 像素

/** minColors：至少画几个色组区块。导出按实际色组数（不留空块）；照原表逐格核对时传 4 */
function buildFabricSheet({ contract, doc, computed, images = [] }, { minColors = 1 } = {}) {
  const g = createGrid("面料表", { cols: COLS, defaultRowHeight: 16 });

  g.merge(1, 1, 1, 10, spaced(COMPANY, 1), "f_title").height(1, 20);
  g.merge(2, 1, 2, 10, spaced("面料单耗及订单配比", 1), "f_title").height(2, 20);

  g.set(3, 1, "合同号", "f_label").set(3, 2, contract.contractNo, "f_big")
    .set(3, 3, "制作工厂", "f_label").set(3, 4, doc.factory, "f_big")
    .set(3, 5, "货号", "f_label").merge(3, 6, 3, 10, doc.artNo, "f_huge").height(3, 30);
  g.set(4, 1, "业务员", "f_label").set(4, 2, contract.salesperson, "f_big")
    .set(4, 3, "类别", "f_label").set(4, 4, doc.category, "f_mid")
    .set(4, 5, "款式", "f_label").merge(4, 6, 4, 10, modelTitle(doc), "f_huge").height(4, 40);
  g.merge(5, 1, 5, 10, "面料明细", "f_section").height(5, 20);
  HEADERS.forEach((h, i) => g.set(6, i + 1, h, "f_td"));
  g.height(6, 20);

  let r = 7;
  const COLOR_BLOCKS = Math.max(minColors, doc.colors.length);
  for (let c = 1; c <= COLOR_BLOCKS; c++) {
    const lines = linesOf(doc, computed, "fabric", c);
    const n = Math.max(ROWS_PER_BLOCK, lines.length);
    const isLastBlock = c === COLOR_BLOCKS;
    g.merge(r, 1, r + n - 1, 1, `第${c}色组`, "f_td");
    g.set(r + n - 1, 1, null, "f_tdEnd");
    for (let i = 0; i < n; i++) {
      const row = r + i;
      const end = isLastBlock && i === n - 1;
      const td = end ? "f_tdEnd" : "f_td";
      const td3 = end ? "f_td3End" : "f_td3";
      const item = lines[i];
      g.height(row, 55);
      g.set(row, 3, `VAR.${c}`, td);
      if (!item) {
        for (const col of [2, 4, 5, 6, 7, 10]) g.set(row, col, null, td);
        g.set(row, 8, null, td3).set(row, 9, null, td3);
        continue;
      }
      const { m, line, calc } = item;
      g.set(row, 2, line.part || m.part, td).set(row, 4, m.name, td).set(row, 5, line.color, td)
        .set(row, 6, m.width == null ? null : m.width - 0.05, td) // 有效门幅 = 门幅 − 5cm 布边
        .set(row, 7, m.gsm, td).set(row, 8, calc.orderUse, td3).set(row, 9, calc.confirmUse, td3)
        .set(row, 10, m.unit, td);
    }
    r += n;
  }

  g.merge(r, 1, r, 10, "印绣花明细", "f_section").height(r, 30);
  r++;
  const prints = doc.materials.filter((m) => m.kind === "print");
  for (const m of prints.length ? prints : [null]) {
    g.set(r, 1, "印花/绣花", "f_printLabel");
    g.merge(r, 2, r, 4, m ? m.name : null, "f_print");
    g.merge(r, 5, r, 10, m ? m.supplier : null, "f_print");
    g.height(r, 30);
    r++;
  }

  if (images.length) {
    g.merge(r, 1, r, 10, "款式图", "f_section").height(r, 30);
    r++;
    for (let i = 0; i < images.length; i += PICS_PER_ROW) {
      g.merge(r, 1, r, 10, null, "f_td").height(r, PIC_ROW_HEIGHT).pictures(r, images.slice(i, i + PICS_PER_ROW));
      r++;
    }
  }
  return g;
}

module.exports = { buildFabricSheet };
