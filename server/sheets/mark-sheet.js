"use strict";
// 唛头表（制作指示——纸箱唛头印刷）：主唛、箱贴配比、侧唛和封箱说明。版式照「2-货号-唛头表」。
// noidinotte 标志放第 7–13 行居中，PAP 20 回收标放在箱贴表右边。
const { createGrid } = require("./grid");
const { LOGOS } = require("./logos");
const { COMPANY, spaced, modelTitle } = require("./common");

const MIN_SIZE_SLOTS = 6; // 箱贴配比表尺码占 E..J

function buildMarkSheet({ doc, computed }, { minColors = 1 } = {}) {
  const sizes = doc.sizes;
  const slots = Math.max(MIN_SIZE_SLOTS, sizes.length);
  const lastCol = 4 + slots;
  const cols = [7.64, 13.5, 9, 34.12, 9, 9, 9, 9, 9, 9, 15]; // E 起是尺码列，都一样宽；最后一列放 PAP 回收标
  while (cols.length < lastCol + 1) cols.splice(cols.length - 1, 0, 9);
  const g = createGrid("唛头表", { cols, defaultRowHeight: 24.95, print: { orientation: "portrait", paperSize: 9, fitToPage: true, margins: { left: 0.2, right: 0.2, top: 0.55, bottom: 0.55 } } });

  for (let i = sizes.length; i < slots; i++) g.hide(5 + i); // 没用到的尺码空列不显示
  const n = Math.max(minColors, doc.colors.length);
  const d = n - 4;
  g.merge(1, 1, 1, 10, spaced(COMPANY, 2), "m_title");
  g.merge(2, 1, 2, 10, "制作指示——纸箱唛头印刷", "m_title");
  g.set(3, 2, doc.artNo, "m_head").set(3, 3, modelTitle(doc), "m_head").set(3, 6, "（胶袋/纸盒）", "m_head");
  g.height(4, 14.25);
  g.set(5, 1, "主唛：印正面、背面两处/位置居中", "m_text");
  g.set(6, 1, "特别注意！箱号单独排列！所有字母和数字一律不允许手写！", "m_left");
  g.merge(7, 1, 13, lastCol + 1, null, "m_text").pictures(7, [LOGOS.noidinotte], { col: 1, rows: 7, span: lastCol + 1 }); // A4 上约 8cm 宽，跟纸面一样

  // 主唛内容
  g.set(15, 3, "C/NO. :", "m_right").set(15, 5, "(请按实际箱号填写)", "m_text");
  g.merge(16, 3, 16, 4, "MADE  IN  P.R.C.", "m_left");
  g.set(17, 3, "ART.NO.:", "m_right").set(17, 4, doc.artNo, "m_center").set(17, 5, "(请根据款式变更)", "m_text");
  g.set(18, 3, "FABRIC MATERIAL :", "m_right").set(18, 4, doc.composition, "m_center").set(18, 5, "(请根据款式的洗水成分变更)", "m_text");
  for (let r = 15; r <= 19; r++) g.height(r, 21);

  // 箱贴：一箱里每色每码几件（正配配比）。原表 4 行色组；这里按实际色组数，后面整体顺延（或提前）d 行
  g.merge(20, 1, 25 + d, 2, "此处贴箱贴", "m_box");
  g.merge(20, 3, 20, 4, "COLOR\\SIZE", "m_box");
  for (let i = 0; i < slots; i++) g.set(20, 5 + i, sizes[i] || null, "m_box");
  for (let k = 1; k <= n; k++) {
    const row = 20 + k;
    const color = doc.colors.find((c) => c.idx === k);
    g.set(row, 3, `VAR ${k}`, "m_varL").set(row, 4, color ? color.name : null, "m_varR");
    for (let i = 0; i < slots; i++) {
      const v = color && sizes[i] ? Number(color.ratio[sizes[i]]) || 0 : null;
      g.set(row, 5 + i, v, "m_box");
    }
  }
  g.merge(25 + d, 3, 25 + d, 4, "QTY", "m_box");
  g.merge(25 + d, 5, 25 + d, lastCol, computed.perBox, "m_box");
  for (let r = 20; r <= 25 + d; r++) g.height(r, 26.25);
  g.merge(21, lastCol + 1, 25 + d, lastCol + 1, null, "m_text").pictures(21, [LOGOS.pap], { col: lastCol + 1, rows: 5 + d });
  g.height(26 + d, 14.25).height(27 + d, 2.25);

  // 侧唛
  const r0 = 28 + d;
  g.set(r0, 1, "侧唛/印两面：", "m_text");
  g.set(r0 + 1, 2, "ART.NO.:", "m_text").set(r0 + 1, 4, doc.artNo, "m_center");
  g.set(r0 + 2, 2, "GROSS WEIGHT :", "m_text").set(r0 + 2, 5, "KGS.", "m_left").set(r0 + 2, 6, "（根据实际重量测定后印刷）", "m_text");
  g.set(r0 + 3, 2, "NET WEIGHT :", "m_text").set(r0 + 3, 5, "KGS.", "m_left").set(r0 + 3, 6, "（根据实际重量测定后印刷）", "m_text");
  g.set(r0 + 4, 2, "MEASURE :", "m_text").set(r0 + 4, 3, "                  *                  *", "m_left")
    .set(r0 + 4, 5, "CM", "m_left").set(r0 + 4, 6, "（根据实际尺寸测定后印刷）", "m_text");
  for (let r = r0 + 1; r <= r0 + 4; r++) g.height(r, 24);
  g.height(r0 + 5, 22.5);

  g.set(r0 + 6, 1, "说明：", "m_text").set(r0 + 6, 2, "★货号、箱号、件重尺 请根据款式填写，内容不允许手写！", "m_text");
  g.set(r0 + 7, 2, "★非正常配比订单，请使用红字或绿字封箱胶带！", "m_text");
  g.set(r0 + 8, 2, "★意大利正常配比订单请使用noidinotte黑色印字胶带封箱！", "m_text");
  for (let r = r0 + 6; r <= r0 + 10; r++) g.height(r, 27.75);
  return g;
}

module.exports = { buildMarkSheet };
