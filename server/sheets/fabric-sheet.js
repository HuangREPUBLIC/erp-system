"use strict";
// 面料表（面料单耗及订单配比）：发给工厂的面料明细，版式照 FW2728 的「2-货号-面料表」，不要确认单耗那列、不留空行
// （没有料的色组整块不出）；最下面加一块款式图（一行 3 张）。
const { createGrid } = require("./grid");
const { COMPANY, spaced, modelTitle, linesOf } = require("./common");

const COLS = [11.81, 41.09, 9.09, 26.63, 31.76, 8.64, 9, 8.64, 9];
const HEADERS = ["配色", "部位", "色组", "物料", "颜色", "有效门幅", "面料克重", "公司单耗", "单位"];
const W = COLS.length;
/** 这一行有没有东西（部位、物料、颜色、门幅、克重、单耗随便一样） */
const filled = ({ m, line, calc }) => [line.part || m.part, m.name, line.color, m.width, m.gsm, calc.orderUse].some((v) => v !== null && v !== undefined && v !== "" && v !== 0);
const PICS_PER_ROW = 3;
const PIC_ROW_HEIGHT = 200; // 磅，约 267 像素

function buildFabricSheet({ contract, doc, computed, images = [] }) {
  const g = createGrid("面料表", { cols: COLS, defaultRowHeight: 16 });

  g.merge(1, 1, 1, W, spaced(COMPANY, 1), "f_title").height(1, 20);
  g.merge(2, 1, 2, W, spaced("面料单耗及订单配比", 1), "f_title").height(2, 20);

  g.set(3, 1, "合同号", "f_label").set(3, 2, contract.contractNo, "f_big")
    .set(3, 3, "制作工厂", "f_label").set(3, 4, doc.factory, "f_big")
    .set(3, 5, "货号", "f_label").merge(3, 6, 3, W, doc.artNo, "f_huge").height(3, 30);
  g.set(4, 1, "业务员", "f_label").set(4, 2, contract.salesperson, "f_big")
    .set(4, 3, "类别", "f_label").set(4, 4, doc.category, "f_mid")
    .set(4, 5, "款式", "f_label").merge(4, 6, 4, W, modelTitle(doc), "f_huge").height(4, 40);
  g.merge(5, 1, 5, W, "面料明细", "f_section").height(5, 20);
  HEADERS.forEach((h, i) => g.set(6, i + 1, h, "f_td"));
  g.height(6, 20);

  let r = 7;
  const blocks = doc.colors.map((c) => [c.idx, linesOf(doc, computed, "fabric", c.idx).filter(filled)]).filter(([, lines]) => lines.length);
  blocks.forEach(([c, lines], b) => {
    const n = lines.length;
    const isLastBlock = b === blocks.length - 1;
    g.merge(r, 1, r + n - 1, 1, `第${c}色组`, "f_td");
    g.set(r + n - 1, 1, null, "f_tdEnd");
    lines.forEach(({ m, line, calc }, i) => {
      const row = r + i;
      const end = isLastBlock && i === n - 1;
      const td = end ? "f_tdEnd" : "f_td";
      const td3 = end ? "f_td3End" : "f_td3";
      g.height(row, 55);
      g.set(row, 3, `VAR.${c}`, td);
      g.set(row, 2, line.part || m.part, td).set(row, 4, m.name, td).set(row, 5, line.color, td)
        .set(row, 6, m.width ? m.width - 0.05 : null, td) // 有效门幅 = 门幅 − 5cm 布边；没填门幅空着
        .set(row, 7, m.gsm, td).set(row, 8, calc.orderUse, td3)
        .set(row, 9, m.unit, td);
    });
    r += n;
  });

  g.merge(r, 1, r, W, "印绣花明细", "f_section").height(r, 30);
  r++;
  const prints = doc.materials.filter((m) => m.kind === "print");
  for (const m of prints.length ? prints : [null]) {
    g.set(r, 1, "印花/绣花", "f_printLabel");
    g.merge(r, 2, r, 4, m ? m.name : null, "f_print");
    g.merge(r, 5, r, W, m ? m.supplier : null, "f_print");
    g.height(r, 30);
    r++;
  }

  if (images.length) {
    g.merge(r, 1, r, W, "款式图", "f_section").height(r, 30);
    r++;
    for (let i = 0; i < images.length; i += PICS_PER_ROW) {
      g.merge(r, 1, r, W, null, "f_td").height(r, PIC_ROW_HEIGHT).pictures(r, images.slice(i, i + PICS_PER_ROW));
      r++;
    }
  }
  return g;
}

module.exports = { buildFabricSheet };
