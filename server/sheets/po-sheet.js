"use strict";
const { slipNo } = require("../domain/slip-no");
// 采购订单（面料/辅料采购订单），版式照公司模板：
// 交期要求之前（抬头、明细、合计）全部从物料数据来；之后左边品质要求、中间印花注意、右边检测指标（都是采购订单上填的），
// 最下面违约条款和落款。检测指标里带「|」的行排成表格（格子之间用 | 隔开，连着几行一张表、第一行当表头）。
const { createGrid } = require("./grid");
const { defaultRoundQty } = require("../../shared/calc");
const { COMPANY } = require("./common");
const T = require("../domain/po-terms");

const COLS = [36, 8.5, 11, 6, 34, 11, 11, 6, 10, 9, 13, 11, 13];
const PIC_COL = 12; // 有物料图时最后多一列「图片」
const PIC_ROW_HEIGHT = 48;
const HEADERS = ["物料名称", "有效门幅", "克重区间", "色系", "颜色", "应用款式", "发往工厂", "单位", "物料单价", "订料数", "订料金额", "附加费用", "总金额"];
const BASE_BLOCKS = { left: [1, 4], mid: [5, 7], right: [8, 13] }; // 条款三栏占的列
const PRINT = { orientation: "landscape", paperSize: 9, fitToPage: true, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4 } };

/** 克重区间：物料名称里写的「125~130G」；名称里没有就用克重 */
function gsmRange(name, gsm) {
  const m = /(\d+(?:\.\d+)?)\s*[~～\-－至]\s*(\d+(?:\.\d+)?)\s*(?:G|g|克)/.exec(name || "");
  if (m) return `${m[1]}-${m[2]}G`;
  return gsm ? `${gsm}G` : "";
}

const ymd = (s) => /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
/** 2026-10-25 → 2026年10月25日 */
const cnDate = (s) => { const m = ymd(s); return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : s || ""; };
/** 2026-09-26 → 2026.9.26（模板落款的写法） */
const dotDate = (s) => { const m = ymd(s); return m ? `${m[1]}.${Number(m[2])}.${Number(m[3])}` : s || ""; };

const widthOfCols = ([c1, c2], cols) => cols.slice(c1 - 1, c2).reduce((a, b) => a + b, 0);
/** 一段文字在给定宽度的合并格里大概要折几行（列宽单位 ≈ 一个数字宽，中文按 2 个算） */
function linesOf(text, width, size = 10) {
  let w = 0;
  for (const ch of String(text)) w += (ch.charCodeAt(0) < 256 ? 0.95 : 1.9) * (size / 10);
  return Math.max(1, Math.ceil(w / (width * 0.95)));
}

/** ctx = { contract, order, lines }（lines 已排好序，带 orderMat、amount） */
function buildPoSheet({ contract, order, lines }) {
  const fabric = !lines.length || lines.some((l) => l.kind === "fabric");
  const what = fabric ? "面料" : "辅料";
  const season = String(contract.contractNo || "").replace(/订单$/, "");
  // 有物料图：最后多一列「图片」，标题、条款跟着拉宽
  const hasPic = lines.some((l) => l.image);
  const cols = hasPic ? [...COLS, PIC_COL] : COLS;
  const LAST = cols.length;
  const BLOCKS = { ...BASE_BLOCKS, right: [BASE_BLOCKS.right[0], LAST] };
  const widthOf = (block) => widthOfCols(block, cols);
  const g = createGrid(`采购订单-${order.poNo}`, { cols, defaultRowHeight: 16, print: PRINT });
  const heights = {};
  const grow = (r, h) => { heights[r] = Math.max(heights[r] || 16, h); };

  g.merge(1, 1, 1, LAST, COMPANY, "p_title");
  g.merge(2, 1, 2, LAST, `${season} ${what}采购订单`, "p_title");
  grow(1, 20); grow(2, 20);
  g.merge(3, 1, 3, 3, `${fabric ? "面料厂" : "供应商"}：${order.supplier}`, "p_text");
  g.merge(4, 4, 4, 8, `甲方（${T.COMPANY_SHORT}）向乙方（${order.supplier}）订购如下${what}：`, "p_text");
  g.set(4, 10, "订单编号：", "p_textR");
  g.merge(4, 11, 4, 13, slipNo("采", contract.contractNo, order.poNo), "p_no");

  HEADERS.forEach((h, i) => g.set(6, i + 1, h, "p_head"));
  if (hasPic) g.set(6, LAST, "图片", "p_head");
  const pictured = new Set(); // 同一条物料按尺码拆成几行的，图只放第一行
  let r = 7;
  let qty = 0;
  let amount = 0;
  let fee = 0;
  for (const l of lines) {
    // 名称、颜色长的折行显示，行高跟着撑开（不然会被右边的格子挡住）
    grow(r, Math.max(linesOf(l.name, COLS[0]), linesOf(l.color, COLS[4])) * 14.5);
    g.set(r, 1, l.name, "p_cellWrap")
      .set(r, 2, l.kind === "fabric" && l.width != null ? l.width - 0.05 : null, "p_cell") // 有效门幅 = 门幅 − 5cm 布边
      .set(r, 3, l.kind === "fabric" ? gsmRange(l.name, l.gsm) : null, "p_cell")
      .set(r, 4, l.shade, "p_cell").set(r, 5, l.color, "p_cellWrap").set(r, 6, l.artNo, "p_cell").set(r, 7, l.factory, "p_cell")
      .set(r, 8, l.unit, "p_cell").set(r, 9, l.price, "p_money")
      .set(r, 10, l.orderMat, !defaultRoundQty(l.unit) || !Number.isInteger(l.orderMat) ? "p_qty2" : "p_qty") // 公斤数两位小数
      .set(r, 11, l.amount - (l.extraFee || 0), "p_money").set(r, 12, l.extraFee || 0, "p_money")
      .set(r, 13, l.amount, "p_money"); // 订料金额不含附加费用；总金额 = 订料金额 + 附加费用
    if (hasPic) {
      g.set(r, LAST, null, "p_cell");
      if (l.image && !pictured.has(l.materialId)) {
        pictured.add(l.materialId);
        grow(r, PIC_ROW_HEIGHT);
        g.pictures(r, [l.image], { col: LAST });
      }
    }
    qty += l.orderMat;
    amount += l.amount - (l.extraFee || 0);
    fee += l.extraFee || 0;
    r++;
  }
  for (let c = 1; c <= LAST; c++) g.set(r, c, null, "p_total");
  const oneUnit = new Set(lines.map((l) => l.unit)).size <= 1; // 单位不一样（公斤、个、米）的数量加起来没意义，只合计金额
  qty = Math.round(qty * 100) / 100;
  const unit = lines.length ? lines[0].unit : "";
  const r2 = (v) => Math.round(v * 100) / 100;
  g.set(r, 6, "合计---", "p_total").set(r, 10, oneUnit ? qty : null, !defaultRoundQty(unit) || !Number.isInteger(qty) ? "p_totalQty2" : "p_totalQty")
    .set(r, 11, r2(amount), "p_totalMoney").set(r, 12, r2(fee), "p_totalMoney").set(r, 13, r2(amount + fee), "p_totalMoney");
  r += 2;

  g.merge(r, 1, r, 8, `交期要求：${order.delivery ? `${cnDate(order.delivery)}前到厂。` : ""}`, "p_bold");
  grow(r, 20);
  r++;

  /** 一段文字占一个合并格，行高按折行数撑开；返回下一行 */
  const para = (row, block, text, style = "p_wrap", size = 10) => {
    g.merge(row, block[0], row, block[1], text, style);
    grow(row, linesOf(text, widthOf(block), size) * size * 1.45);
    return row + 1;
  };
  // 右边检测指标一行一行排；左边品质要求、中间印花注意各是一整块文字，跟右边一样高（文字更长就把最后一行撑高）
  const top = r;
  g.merge(top, BLOCKS.left[0], top, BLOCKS.left[1], "品质要求：", "p_text");
  let right = top;
  let inTable = false;
  for (const line of String(order.testNote || "").split("\n").map((x) => x.trim()).filter(Boolean)) {
    if (!line.includes("|")) {
      inTable = false;
      right = para(right, BLOCKS.right, line);
      continue;
    }
    const [item = "", limit = "", ...rest] = line.split("|").map((x) => x.trim());
    const note = rest.join(" ").trim();
    const st = inTable ? "p_tbl" : "p_tblHead";
    inTable = true;
    g.merge(right, 8, right, 10, item, st).set(right, 11, limit, st).merge(right, 12, right, LAST, note, st);
    grow(right, Math.max(linesOf(item, widthOf([8, 10]), 8), linesOf(limit, 9, 8), linesOf(note, widthOf([12, LAST]), 8)) * 8 * 1.5);
    right++;
  }
  right = Math.max(right, top + 2); // 检测指标空着时左边、中间也至少占一行

  const quality = String(order.quality || "").split("\n").map((x) => x.trim()).filter(Boolean);
  const printNote = String(order.printNote || "").trim();
  const need = Math.max(
    quality.reduce((t, p) => t + linesOf(p, widthOf(BLOCKS.left)), 0),
    printNote ? linesOf(printNote, widthOf(BLOCKS.mid)) : 0,
  ) * 14.5 + 6;
  let have = 0;
  for (let row = top + 1; row < right; row++) have += heights[row] || 16;
  if (need > have) grow(right - 1, (heights[right - 1] || 16) + need - have);
  if (quality.length) g.merge(top + 1, BLOCKS.left[0], right - 1, BLOCKS.left[1], quality.join("\n"), "p_wrap");
  if (printNote) g.merge(top + 1, BLOCKS.mid[0], right - 1, BLOCKS.mid[1], printNote, "p_wrap");
  r = right + 1;

  for (const c of T.CLAUSES) r = para(r, [1, LAST], c, "p_clause");
  r++;
  for (const t of ["请严守交期，确保质量！", `订单负责人：${order.owner}`, `落单日期：${dotDate(order.orderDate)}`]) {
    g.merge(r, 1, r, 3, t, "p_text");
    r++;
  }
  for (const [row, h] of Object.entries(heights)) g.height(Number(row), Math.round(h * 10) / 10);
  return g;
}

/**
 * 辅料采购订单（车缝、包装辅料），照公司辅料模板：抬头带负责人（工厂管理里填的），
 * 列 = 物料品类、物料名称、物料尺寸、物料颜色、物料图示、应用款式、发往工厂、单位、物料单价、附加费用、订料数、订料金额（含附加费用），
 * 下面的条款按这家辅料厂在工厂管理里选的那套（trimTerms），不要品质要求、检测指标那些（那是面料的）。
 */
const TRIM_HEAD = ["物料品类", "物料名称", "物料尺寸", "物料颜色", "物料图示", "应用款式", "发往工厂", "单位", "物料单价", "附加费用", "订料数", "订料金额"];
const TRIM_COLS = [10, 34, 11, 30, 12, 10, 10, 6, 9, 9, 10, 12];
function buildTrimPoSheet({ contract, order, lines, contact = "", terms = 1 }) {
  const season = String(contract.contractNo || "").replace(/订单$/, "");
  const g = createGrid(`采购订单-${order.poNo}`, { cols: TRIM_COLS, defaultRowHeight: 16, print: PRINT });
  const L = TRIM_COLS.length;
  g.merge(1, 1, 1, L, COMPANY, "p_title").merge(2, 1, 2, L, `${season} 辅料采购订单`, "p_title").height(1, 20).height(2, 20);
  g.merge(3, 1, 3, 2, `辅料厂：${order.supplier}`, "p_text").merge(4, 1, 4, 2, `负责人：${contact}`, "p_text");
  g.merge(4, 4, 4, 7, `甲方（${T.COMPANY_SHORT}）向乙方（${order.supplier}）订购如下辅料：`, "p_text");
  g.set(4, 10, "订单编号：", "p_textR").merge(4, 11, 4, 12, order.poNo, "p_no");
  TRIM_HEAD.forEach((h, i) => g.set(6, i + 1, h, "p_head"));
  const pictured = new Set();
  let r = 7, qty = 0, amount = 0;
  for (const l of lines) {
    const h = Math.max(16, Math.max(linesOf(l.name, TRIM_COLS[1]), linesOf(l.color, TRIM_COLS[3])) * 14.5);
    g.set(r, 1, l.label, "p_cell").set(r, 2, l.name, "p_cellWrap").set(r, 3, l.spec || null, "p_cell").set(r, 4, l.color, "p_cellWrap").set(r, 5, null, "p_cell")
      .set(r, 6, l.artNo, "p_cell").set(r, 7, l.factory, "p_cell").set(r, 8, l.unit, "p_cell").set(r, 9, l.price, "p_money")
      .set(r, 10, l.extraFee || null, "p_money").set(r, 11, l.orderMat, !defaultRoundQty(l.unit) || !Number.isInteger(l.orderMat) ? "p_qty2" : "p_qty")
      .set(r, 12, l.amount, "p_money");
    g.height(r, h);
    if (l.image && !pictured.has(l.materialId)) {
      pictured.add(l.materialId);
      g.height(r, Math.max(h, PIC_ROW_HEIGHT)).pictures(r, [l.image], { col: 5 });
    }
    qty += l.orderMat;
    amount += l.amount;
    r++;
  }
  for (let c = 1; c <= L; c++) g.set(r, c, null, "p_total");
  const oneUnit = new Set(lines.map((l) => l.unit)).size <= 1;
  qty = Math.round(qty * 100) / 100;
  g.set(r, 7, "合计---", "p_total").set(r, 11, oneUnit ? qty : null, Number.isInteger(qty) ? "p_totalQty" : "p_totalQty2").set(r, 12, Math.round(amount * 100) / 100, "p_totalMoney");
  r++;
  const set = trimTerms(terms, order);
  for (const t of set.body) {
    if (t === "") { r++; continue; }
    g.merge(r, 1, r, L, t, "p_text").height(r, linesOf(t, TRIM_COLS.reduce((x, y) => x + y, 0)) * 15), r++;
  }
  r++;
  for (const t of set.tail) g.merge(r, 1, r, 3, t, "p_text"), r++;
  return g;
}

const PACK_SHIP = ["★包装要求：每种物料每个颜色按照对应的工厂/货号分开包装，以便工厂容易查找使用！",
  "★发货要求：按照分厂指示直接发至各服装厂，发货必须附有明细单，单上明确标注对应的货号！"];
/** 辅料采购订单下面的条款，三套（工厂管理里给每家辅料厂选，没选 = 1）：body 一行一条（"" 空一行），tail 落款 */
function trimTerms(n, order) {
  const due = order.delivery ? `${cnDate(order.delivery)}前发货。` : "";
  const sign = ["请严守交期，确保质量！", `订单负责人：${order.owner || ""}`, `落单日期：${dotDate(order.orderDate)}`];
  if (Number(n) === 2) return { // 包装辅料厂（胶袋、纸盒、吊牌）
    body: [`★交期：${due}`, "★要求1：必须按照公司指示分好各服装厂所需的数量并安排发货，发货必须附有明细单以供工厂核对发货数！",
      "★要求2：胶袋材质、式样、印刷版等完全按照公司确认的样品！", "★要求3：胶袋尺寸必须精确！", "★要求4：胶袋开口处滑轨必须牢固，不可让拉头很轻易地拉掉！",
      "★要求5：纸质、克重及靠背板、印字拷贝纸的品质必须严格按照双方均确认的品质！",
      "★要求6：必须注意盒盖、盒底打包包装时规格不能过大，否则在搬运过程中造成的破损一律由贵司承担；条形码放置位置一定要标识清楚，容易查找！"],
    tail: [`订货人：${order.owner || ""}`, `订货日期：${dotDate(order.orderDate)}`],
  };
  if (Number(n) === 3) return { // 扣子、标类等要追染的
    body: [`★交期要求：${due}`, "★以上单价包含13%增值税、到厂运费及染色费，不含任何其他附加费用！", "★附加要求：以上全部辅料颜色须追染随附色样，大货投产前首先确认颜色样！",
      "注意1：所有扣子（包含印花扣）大货绝对不允许摩擦掉色、整烫遇热掉色！", "注意2：所有涉及金粉、银粉、彩粉的扣子，大货绝对不允许掉粉沾污衣服！",
      "注意3：所有涉及千鸟格、网格及条纹的印花扣均要求定位印！", ...PACK_SHIP, "",
      "***交期延误及错发工厂违约条款：以上辅料进厂日期和发往工厂经甲乙双方确认后，乙方无论任何原因造成的延误及错发漏发等，甲方有权按照本合同标的金额的1%对乙方进行扣款，且若同时违约甲方有权叠加扣款***"],
    tail: sign,
  };
  return { body: [`★交期要求：${due}`, "★以上单价包含13%增值税、不含运费！", ...PACK_SHIP], tail: sign };
}

module.exports = { buildPoSheet, buildTrimPoSheet, gsmRange };
