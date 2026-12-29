"use strict";
// 入库单、出库单（冲单、退库单也是这个样子；照公司财务那两张表）：抬头「入库单 / 出库单」、单位（供应商 / 工厂）、日期，
// 明细 订单号 | 业务员 | 名称 | 单位 | 数量 | 单价 | 金额，同一个订单号（同一个业务员）的几行合并成一格；最后合计、制单人。
// 原表第一列是发票号，这里换成订单号（采购订单编号）；用户要求出入库都带上业务员，加在订单号后面。
// 金额每行先取到分，合计 = 各行相加（跟原表一样）。公斤、米这类单位的数量一律两位小数（200.00）。
// 同一个文件里还有采购入库、采购出库台账（照用户给的参考表）。
const { createGrid } = require("./grid");
const { defaultRoundQty, split } = require("../../shared/calc");

const COLS = [14, 10, 34, 8, 12, 14, 16];
const HEADERS = ["订单号", "业务员", "名称", "单位", "数量", "单价", "金额"];
// 入库单按货号分行：业务员后面加一列货号
const ART_COLS = [14, 10, 12, 30, 8, 12, 14, 16];
const ART_HEADERS = ["订单号", "业务员", "货号", "名称", "单位", "数量", "单价", "金额"];
const PRINT = { orientation: "portrait", paperSize: 9, fitToPage: true, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5 } };
const { zh, norm } = require("../utils/values");
const round2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;
/** 数量两位小数吗：公斤、米、码这类单位一律两位；个、条这类是整数就写整数 */
const twoDec = (unit, v) => !defaultRoundQty(unit) || !Number.isInteger(v);
/** 2026-12-31 → 2026年12月31日 */
const cnDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : s || "";
};

/**
 * slip = { title, party, date, no（本单号）, inNo（出库单写来自哪张入库单）, maker, withArtNo（加货号列）,
 *          groups: [{ no, salesperson, rows: [{ artNo, name, color, unit, qty, price }] }] }
 */
function buildSlipSheet({ title, party, date, no, inNo, maker, groups, withArtNo }) {
  const heads = withArtNo ? ART_HEADERS : HEADERS;
  const N = heads.length;
  const c = Object.fromEntries(heads.map((h, i) => [h, i + 1]));
  const g = createGrid(title, { cols: withArtNo ? ART_COLS : COLS, defaultRowHeight: 22, print: PRINT });
  g.merge(1, 1, 1, N, title, "s_title").height(1, 30);
  g.set(2, 1, "单位：", "s_label").merge(2, 2, 2, c.名称, party || "", "s_party").merge(2, c.名称 + 1, 2, N, cnDate(date), "s_date");
  let r = 3;
  const nos = [no && `${title}号：${no}`, inNo && `入库单号：${inNo}`].filter(Boolean);
  if (nos.length) g.merge(r, 1, r++, N, nos.join("　　"), "s_label");
  heads.forEach((h, i) => g.set(r, i + 1, h, "s_head"));
  r++;
  let total = 0;
  for (const grp of groups) {
    const rows = grp.rows.filter((x) => x.qty);
    if (!rows.length) continue;
    const start = r;
    for (const x of rows) {
      const price = x.price === null || x.price === undefined ? null : Number(x.price);
      const amount = round2(x.qty * (price || 0));
      total += amount;
      if (withArtNo) g.set(r, c.货号, x.artNo || "", "s_cell");
      g.set(r, c.名称, [x.name, x.color].filter(Boolean).join(" "), "s_cell").set(r, c.单位, x.unit, "s_cell")
        .set(r, c.数量, x.qty, twoDec(x.unit, x.qty) ? "s_dec" : "s_int").set(r, c.单价, price, "s_price")
        .set(r, c.金额, amount, "s_money");
      r++;
    }
    for (const [col, v] of [[1, grp.no || "—"], [2, grp.salesperson || ""]]) {
      if (r - 1 > start) g.merge(start, col, r - 1, col, v, "s_cell");
      else g.set(start, col, v, "s_cell");
    }
  }
  for (let k = 1; k <= N; k++) g.set(r, k, null, "s_cell");
  g.set(r, c.名称, "合计", "s_cell").set(r, N, round2(total), "s_total");
  g.height(r, 26);
  g.merge(r + 1, N - 1, r + 1, N, `制单人：${maker || ""}`, "s_maker");
  return g;
}

/** 2026-12-11 → 12月11日（参考表的写法） */
const mdDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  return m ? `${Number(m[2])}月${Number(m[3])}日` : s || "";
};
const LEDGER_COLS = [11, 12, 9, 13, 24, 15, 11, 7, 10, 12, 13];
const LEDGER = {
  in: ["入库日期", "合同号", "业务员", "供应商", "采购品名", "颜色", "入库数量", "单位", "采购单价", "采购金额", "服装工厂"],
  out: ["出库日期", "合同号", "业务员", "供应商", "采购品名", "颜色", "出库数量", "单位", "采购单价", "采购金额", "出库工厂"],
};
const LEDGER_PRINT = { orientation: "landscape", paperSize: 9, fitToPage: true, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4 } };

/**
 * 采购入库 / 采购出库台账：黄底标题一行、表头一行，下面一条一行。
 * 冲（退回供应商）、退库是负数，红字；同名同色连着几行的后面加一行小计（减掉冲、退库）；最后一行合计 = 上面每条的金额相加（小计不再算一遍）。
 * ledger = { kind: "in" | "out", rows: [{ date, no, salesperson, supplier, name, color, qty, unit, price, factory }] }
 */
function buildLedgerSheet({ kind, rows }) {
  const title = kind === "in" ? "采购入库" : "采购出库";
  const heads = LEDGER[kind];
  const g = createGrid(title, { cols: LEDGER_COLS, defaultRowHeight: 20, print: LEDGER_PRINT });
  g.merge(1, 1, 1, heads.length, title, "l_title").height(1, 22);
  heads.forEach((h, i) => g.set(2, i + 1, h, "l_head"));
  let r = 3;
  const priceOf = (x) => (x.price === null || x.price === undefined ? null : Number(x.price));
  const amountOf = (x) => (priceOf(x) === null ? null : Math.sign(x.qty) * round2(Math.abs(x.qty) * priceOf(x))); // 退库跟出库、冲跟入库照一样的数取到分，才抵得平
  const amountSum = (list) => round2(list.reduce((t, y) => t + (amountOf(y) || 0), 0));
  // 小计：连着几行同一种料加成一行；单价不一样的不写单价
  const subRow = (list) => {
    const x = list[0], qty = round2(list.reduce((t, y) => t + y.qty, 0)), same = list.every((y) => Math.abs((priceOf(y) || 0) - (priceOf(x) || 0)) < 5e-5); // 均价带浮点尾巴
    g.merge(r, 1, r, 4, "小计", "l_cell_sub").set(r, 5, x.name || "", "l_cell_sub").set(r, 6, x.color || "", "l_cell_sub")
      .set(r, 7, qty, twoDec(x.unit, qty) ? "l_dec_sub" : "l_int_sub").set(r, 8, x.unit || "", "l_cell_sub")
      .set(r, 9, same ? priceOf(x) : null, "l_price_sub").set(r, 10, amountSum(list), "l_dec_sub").set(r++, 11, "", "l_cell_sub");
  };
  const keyOf = (x) => JSON.stringify([x.name, x.color, x.unit]);
  let run = [];
  rows.forEach((x, i) => {
    const st = (k) => `l_${k}${x.qty < 0 ? "_red" : ""}`;
    [mdDate(x.date), x.no, x.salesperson, x.supplier, x.name, x.color].forEach((v, c) => g.set(r, c + 1, v || "", st("cell")));
    g.set(r, 7, x.qty, st(twoDec(x.unit, x.qty) ? "dec" : "int")).set(r, 8, x.unit || "", st("cell"))
      .set(r, 9, priceOf(x), st("price")).set(r, 10, amountOf(x), st("dec")).set(r++, 11, x.factory || "", st("cell"));
    const k = keyOf(x);
    run.push(x);
    if (i + 1 < rows.length && keyOf(rows[i + 1]) === k) return;
    if (run.length > 1) subRow(run);
    run = [];
  });
  g.merge(r, 1, r, 9, "合计", "l_cell_sum").set(r, 10, amountSum(rows), "l_dec_sum").set(r, 11, "", "l_cell_sum");
  return g;
}

const flowKey = (x) => JSON.stringify([x.no, x.supplier, x.name, x.color, x.unit].map(norm)); // 一张合同的一种料

/**
 * 入库的每行照实际发到哪个工厂分（出库 − 退库）：先给入库时定的工厂，剩下的给后来改发的，再剩的是冲掉的（算「冲」，跟红字那行抵掉），还没发出去的算「仓库」。
 * 只换 parts 和 factory（采购入库台账的服装工厂，几个的写在一起；冲掉的不写），数量、金额不动；冲的行照旧
 */
function partsSent(rows, outs) {
  const sent = new Map(); // 一种料 → 工厂 → 还没分掉的净出库
  const add = (x, f, qty) => {
    const k = flowKey(x), m = sent.get(k) || new Map();
    sent.set(k, m.set(f, round2((m.get(f) || 0) + qty)));
  };
  for (const x of outs) add(x, x.factory || "", x.qty);
  for (const x of rows) if (x.qty < 0) add(x, "冲", -x.qty);
  const res = rows.map((x) => (x.qty < 0 ? { x, left: 0, parts: x.parts } : { x, left: x.qty, parts: {} }));
  for (const planned of [true, false]) {
    for (const y of res) {
      const m = sent.get(flowKey(y.x)) || [];
      for (const [f, n] of m) {
        const q = round2(Math.min(n, y.left, planned ? y.x.parts[f] || 0 : Infinity));
        if (q <= 0) continue;
        y.parts[f] = round2((y.parts[f] || 0) + q);
        y.left = round2(y.left - q);
        m.set(f, round2(n - q));
      }
    }
  }
  return res.map(({ x, left, parts }) => {
    if (x.qty < 0) return x;
    const all = left > 0 ? { ...parts, 仓库: left } : parts;
    return { ...x, parts: all, factory: Object.keys(all).filter((f) => f && f !== "冲").join("、") };
  });
}

/**
 * 应付供应商明细：采购入库台账的行（收到多少付多少，出库、退库不影响合计）按 供应商 → 实际发到的服装工厂 排，不止一个工厂的每个工厂加小计，每个供应商一行合计；
 * 还在仓库的排在工厂后面，冲（退回供应商的）排在这个供应商最后，红字负数，它上面是冲掉的那部分入库。outs = 采购出库台账的行。台账一行有几个工厂的，数量、金额按各工厂分到分，所以这里的合计跟台账的采购金额一样
 */
function buildPayableSheet(rows, outs) {
  const heads = ["供应商", "服装工厂", "入库日期", "合同号", "业务员", "采购品名", "颜色", "入库数量", "单位", "采购单价", "应付金额"];
  const N = heads.length;
  const g = createGrid("应付供应商", { cols: [13, 13, 11, 12, 9, 24, 15, 11, 7, 10, 13], defaultRowHeight: 20, print: LEDGER_PRINT });
  g.merge(1, 1, 1, N, "应付供应商", "l_title").height(1, 22);
  heads.forEach((h, i) => g.set(2, i + 1, h, "l_head"));
  const map = new Map();
  for (const x of partsSent(rows, outs)) {
    const sup = map.get(x.supplier || "") || new Map(), names = Object.keys(x.parts);
    const sign = Math.sign(x.qty), cut = (v) => split(round2(v), names.map((f) => sign * x.parts[f]), false); // 冲的整行是负的
    const qtys = cut(Math.abs(x.qty)), amounts = cut(Math.abs(x.qty) * (Number(x.price) || 0));
    names.forEach((f, i) => sup.set(f, [...(sup.get(f) || []), { x, qty: sign * qtys[i], amount: sign * amounts[i] }]));
    map.set(x.supplier || "", sup);
  }
  const sum = (list) => round2(list.reduce((t, y) => t + y.amount, 0));
  const rank = ([f]) => ["仓库", "冲"].indexOf(f); // 工厂、仓库、冲
  let r = 3;
  const totalRow = (label, list, st) => g.merge(r, 1, r, N - 1, label, `l_cell_${st}`).set(r++, N, sum(list), `l_dec_${st}`);
  for (const [supplier, sup] of [...map].sort(([a], [b]) => zh(a, b))) {
    const who = supplier || "（没填供应商）";
    for (const [f, list] of [...sup].sort((a, b) => rank(a) - rank(b) || zh(a[0], b[0]))) {
      const factory = f || "（没填工厂）";
      for (const { x, qty, amount } of list) {
        const red = qty < 0 ? "_red" : "";
        [who, factory, mdDate(x.date), x.no, x.salesperson, x.name, x.color].forEach((v, i) => g.set(r, i + 1, v || "", `l_cell${red}`));
        g.set(r, 8, qty, `l_${twoDec(x.unit, qty) ? "dec" : "int"}${red}`).set(r, 9, x.unit || "", `l_cell${red}`)
          .set(r, 10, x.price ?? null, `l_price${red}`).set(r++, N, x.price == null ? null : amount, `l_dec${red}`);
      }
      if (list.length > 1 && sup.size > 1) totalRow(`${who}　${factory}　小计`, list, "sub");
    }
    totalRow(`${who}　合计`, [...sup.values()].flat(), "sum");
  }
  if (map.size > 1) totalRow("总计", [...map.values()].flatMap((sup) => [...sup.values()].flat()), "sum");
  return g;
}

/**
 * 出入库明细：一张合同的一种料一段，照日期把入库、出库、退库、冲（退给供应商）排在一起，每段小计 = 实际入库、实际出库（退库、冲是红字负数，已经减掉）。
 * ins / outs = 采购入库、采购出库台账的行
 */
function buildFlowSheet(ins, outs) {
  const heads = ["日期", "类别", "合同号", "业务员", "供应商", "采购品名", "颜色", "入库数量", "出库数量", "单位", "采购单价", "应付金额", "工厂 / 供应商"];
  const N = heads.length;
  const g = createGrid("出入库明细", { cols: [11, 14, 12, 9, 13, 24, 15, 11, 11, 7, 10, 13, 14], defaultRowHeight: 20, print: LEDGER_PRINT });
  g.merge(1, 1, 1, N, "出入库明细", "l_title").height(1, 22);
  heads.forEach((h, i) => g.set(2, i + 1, h, "l_head"));
  const TYPES = ["入库", "出库", "退库", "冲（退供应商）"];
  const groups = new Map();
  for (const [x, t] of [...ins.map((x) => [x, x.qty < 0 ? 3 : 0]), ...outs.map((x) => [x, x.qty < 0 ? 2 : 1])]) {
    const k = flowKey(x);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ x, t, isIn: t === 0 || t === 3 });
  }
  const due = ({ x, isIn }) => (!isIn || x.price == null ? 0 : Math.sign(x.qty) * round2(Math.abs(x.qty) * x.price)); // 跟采购入库台账一样取到分
  const sum = (list, f) => round2(list.reduce((s, y) => s + f(y), 0));
  let r = 3, total = 0;
  const num = (c, unit, v, st = "") => g.set(r, c, v, `l_${twoDec(unit, v ?? 0) ? "dec" : "int"}${st}`);
  for (const list of [...groups.values()].sort(([a], [b]) => zh(a.x.no, b.x.no))) {
    list.sort((a, b) => (!a.x.date) - (!b.x.date) || a.x.date.localeCompare(b.x.date) || a.t - b.t);
    for (const y of list) {
      const { x, t, isIn } = y, st = x.qty < 0 ? "_red" : "";
      [mdDate(x.date), TYPES[t], x.no, x.salesperson, x.supplier, x.name, x.color].forEach((v, i) => g.set(r, i + 1, v || "", `l_cell${st}`));
      num(8, x.unit, isIn ? x.qty : null, st);
      num(9, x.unit, isIn ? null : x.qty, st);
      g.set(r, 10, x.unit || "", `l_cell${st}`).set(r, 11, x.price, `l_price${st}`).set(r, 12, isIn ? due(y) : null, `l_dec${st}`)
        .set(r++, 13, (t === 3 ? x.supplier : x.factory) || "", `l_cell${st}`);
    }
    const { x } = list[0], amount = sum(list, due);
    g.merge(r, 1, r, 5, "小计", "l_cell_sub").set(r, 6, x.name || "", "l_cell_sub").set(r, 7, x.color || "", "l_cell_sub");
    num(8, x.unit, sum(list, (y) => (y.isIn ? y.x.qty : 0)), "_sub");
    num(9, x.unit, sum(list, (y) => (y.isIn ? 0 : y.x.qty)), "_sub");
    g.set(r, 10, x.unit || "", "l_cell_sub").set(r, 11, null, "l_price_sub").set(r, 12, amount, "l_dec_sub").set(r++, 13, "", "l_cell_sub");
    total += amount;
  }
  g.merge(r, 1, r, 11, "合计", "l_cell_sum").set(r, 12, round2(total), "l_dec_sum").set(r, 13, "", "l_cell_sum");
  return g;
}

module.exports = { buildSlipSheet, buildLedgerSheet, buildPayableSheet, buildFlowSheet, partsSent };
