"use strict";
// 印绣花这几张，照公司参考表：
// 印绣加工合同（印绣厂的采购合同就用这个样式，条款固定）、印绣花加工明细表、订单排产明细及工费确认表、面料分厂发货明细单。
const { createGrid } = require("./grid");
const { COMPANY } = require("./common");
const { table, titled, sum, bySupplier } = require("./packing-sheet");

const PRINT = { orientation: "landscape", paperSize: 9, fitToPage: true, margins: { left: 0.39, right: 0.39, top: 0.39, bottom: 0.39 } };
const TERMS = [
  "★以上单价包含13%增值税以及取片回片的运费！",
  "要求1：印/绣花厂生产前必须仔细核对工艺指示单，产前样确认无误后方可投产；未经仔细核对盲目投产造成的损失由印/绣花厂自行负责；",
  "要求2：印/绣花厂必须按照约定的交期回片，造成服装厂工时损失以及交期延误的损失由印/绣花厂自行承担。",
];
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const dotDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ""); return m ? `${m[1]}.${Number(m[2])}.${Number(m[3])}` : s || ""; };

/** 印绣加工合同：ctx = 采购合同导出的 { contract, order, lines }，contact = 工厂管理里这家印绣厂的负责人 */
function buildPrintContract({ contract, order, lines, contact = "" }) {
  const cols = [22.7, 11.9, 28.3, 11.5, 11.5, 11.5, 11.5, 10.6, 7.9, 13.5, 9.8, 17.2];
  const g = createGrid(`印绣加工合同-${order.poNo}`, { cols, defaultRowHeight: 18, print: PRINT });
  g.merge(1, 1, 1, 12, COMPANY, "p_title").merge(2, 1, 2, 12, `${String(contract.contractNo || "").replace(/订单$/, "")} 印绣加工合同`, "p_title").height(1, 22).height(2, 22);
  g.merge(3, 1, 3, 3, `印绣厂：${order.supplier}`, "p_text").merge(4, 1, 4, 3, `负责人：${contact}`, "p_text");
  g.set(4, 11, "订单编号：", "p_textR").set(4, 12, order.poNo, "p_no");
  ["加工类别", "加工部位", "加工内容", "货号", "款式号", "款式", "面料描述", "服装厂", "单位", "印绣单价", "订单数", "印绣金额"]
    .forEach((h, i) => g.set(6, i + 1, h, "p_head"));
  let r = 7;
  for (const l of lines) {
    const st = l.style || {};
    [l.label, l.part, l.name, l.artNo, st.modelNo, st.modelName, st.fabricDesc, l.factory || st.factory, l.unit]
      .forEach((v, i) => g.set(r, i + 1, v, "p_cellWrap"));
    g.set(r, 10, l.price, "p_money").set(r, 11, l.orderMat, "p_qty").set(r, 12, r2(l.amount), "p_money");
    r++;
  }
  for (let c = 1; c <= 12; c++) g.set(r, c, null, "p_total");
  g.set(r, 8, "合计---", "p_total").set(r, 11, sum(lines.map((l) => l.orderMat)), "p_totalQty").set(r, 12, r2(sum(lines.map((l) => l.amount))), "p_totalMoney");
  r += 2;
  for (const t of TERMS) g.merge(r, 1, r, 12, t, "p_text"), r++;
  r += 2;
  for (const t of [`订单负责人：${order.owner || ""}`, `落单日期：${dotDate(order.orderDate)}`]) g.merge(r, 1, r, 3, t, "p_text"), r++;
  return g;
}

const STYLE7 = (st) => [st.salesperson, st.category, st.artNo, st.modelNo, st.modelName, st.fabricDesc, st.factory];
const HEAD7 = ["业务员", "类别", "货号", "款式号", "款式", "面料描述", "排产工厂"];
const prints = (doc) => doc.materials.filter((m) => m.kind === "print" && (m.name || m.label));
const priceOf = (m) => { const l = (m.lines || []).find((x) => x.price !== null && x.price !== undefined && x.price !== ""); return l ? Number(l.price) : null; };
/** 配色图：货号的第一张款式图 */
const picOf = (ctx) => (ctx.images && ctx.images[0]) || null;
const withPics = (g, list, col) => { list.forEach((pic, i) => { if (pic) g.height(i + 3, 50).pictures(i + 3, [pic], { col }); }); return g; };

/** 印绣花加工明细表：一个货号的一种印绣花一行；items = 各货号 stylesService.context（已按货号排）；supplier 给了只要这家的 */
function buildPrintDetailSheet(items, pre, supplier = "") {
  const list = items.flatMap((ctx) => prints(ctx.doc).filter((m) => !supplier || m.supplier === supplier).map((m) => ({ ctx, m })));
  if (!list.length) return null;
  const rows = list.map(({ ctx, m }) => [...STYLE7(ctx.doc), ctx.doc.patternMaker, null, ctx.computed.basis.all.order, m.name || m.label, m.supplier, priceOf(m)]);
  rows.push([...Array(9).fill(null), sum(list.map(({ ctx }) => ctx.computed.basis.all.order)), null, null, null]);
  const g = table("印绣花加工明细表", [...HEAD7, "板师", "配色图", "订单总数", "印绣花内容", "印绣花厂", "印绣花费"], rows,
    [8.8, 22.8, 15, 23, 24, 16.5, 12.3, 8.8, 12, 12, 40, 13.8, 12.4], "印绣花加工");
  return titled(withPics(g, list.map(({ ctx }) => picOf(ctx)), 9), pre);
}

/** 订单排产明细及工费确认表：一个货号一行；确认加工费 = 胶袋工费；没印绣花的写「无」「*****」 */
function buildScheduleSheet(items, pre) {
  const n = (ctx, k) => ctx.computed.basis[k].order;
  const rows = items.map((ctx) => {
    const labor = ctx.doc.materials.find((m) => m.kind === "labor" && m.basis === "bag");
    const ps = prints(ctx.doc);
    return [...STYLE7(ctx.doc), ctx.doc.patternMaker, null, labor ? priceOf(labor) : null, n(ctx, "bag"), n(ctx, "box"), n(ctx, "all"),
      ps.length ? ps.map((m) => m.name || m.label).join("、") : "无", ps.length ? [...new Set(ps.map((m) => m.supplier).filter(Boolean))].join("、") : "*****"];
  });
  rows.push([...Array(10).fill(null), ...["bag", "box", "all"].map((k) => sum(items.map((ctx) => n(ctx, k)))), null, null]);
  const g = table("订单排产明细及工费确认表", [...HEAD7, "板师", "配色图", "确认加工费", "胶袋订单数", "纸盒订单数", "总订单数", "印绣花内容", "印绣花厂"], rows,
    [7.4, 23.8, 8.6, 13, 16.6, 17, 9.4, 7.4, 12, 11.5, 11.5, 11.5, 9.4, 36.4, 14], "订单排产及工费确认");
  return titled(withPics(g, items.map(picOf), 9), pre);
}

/** 面料分厂发货明细单：一个供应商一张 */
const buildFabricShipSheets = (lines, pre) => bySupplier(lines).map(([sup, ls]) => fabricShipSheet(`${sup}-面料分厂发货明细单`, ls, pre));

/** 发往工厂一块（块之间空一行），同供应商同名同色的订料数加起来；不要货号、款式这些 */
function fabricShipSheet(name, lines, pre) {
  const m = new Map();
  for (const l of lines) {
    const factory = l.factory || (l.style || {}).factory || "待定";
    const k = JSON.stringify([factory, l.name, l.color]);
    const x = m.get(k) || { sps: new Set(), factory, supplier: l.supplier, name: l.name, color: l.color, qty: 0 };
    if (l.salesperson) x.sps.add(l.salesperson);
    x.qty += Number(l.orderMat) || 0;
    m.set(k, x);
  }
  const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
  const list = [...m.values()].sort((a, b) => zh(a.factory, b.factory) || zh(a.name, b.name) || zh(a.color, b.color));
  const rows = [];
  list.forEach((x, i) => {
    if (i && x.factory !== list[i - 1].factory) rows.push(Array(6).fill(null)); // 换厂空一行
    rows.push([[...x.sps].join("、"), x.supplier, x.factory, x.name, x.color, r2(x.qty)]);
  });
  return titled(table(name, ["业务员", "供应商", "发往工厂", "物料名称", "物料颜色", "订料数"], rows, [9.4, 14.6, 12.4, 70, 40, 14.4], "面料分厂发货"), pre);
}

module.exports = { buildPrintContract, buildPrintDetailSheet, buildScheduleSheet, buildFabricShipSheets };
