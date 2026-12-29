"use strict";
// 核心计算跟 FW2728 原表逐格核对：总表右半边（分数、汇总、尺码标）、左半边（订单/出运数、物料各列）、决算。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { computeStyle, batchesOf, roundsToInt, defaultRoundQty, todoList } = require("../shared/calc");
const { cell, colNo, assertClose } = require("./helpers/expected");
const { styles, EXCEL_ROWS } = require("./fixtures/fw2728-docs");

const MASTER = "物料明细总表";
const SIZE_COLS = { XS: "BH", S: "BI", M: "BJ", L: "BK", XL: "BL" };

// 右半边：每种分数的 4 行（按色组）在货号块里的起始偏移，顺序同合同默认 6 种分数
const PACKING_ROW = [4, 8, 12, 20, 24, 28];

/**
 * 右半边一行：对比每个尺码和合计 BR；只比原表有值的格子（空色组原表是 0，也会比）。
 * round：按尺码订的物料数量四舍五入了，跟原表取整后的值比，合计 = 各码取整后相加
 */
function checkSizeRow(row, qtyBySize, label, round = false) {
  let total = 0;
  let roundedTotal = 0;
  for (const [size, col] of Object.entries(SIZE_COLS)) {
    const v = (qtyBySize && qtyBySize[size]) || 0;
    total += v;
    const want = cell(MASTER, row, col);
    if (want === undefined) continue;
    roundedTotal += Math.round(want);
    assertClose(v, round ? Math.round(want) : want, `${label} 第${row}行 ${col}`);
  }
  const want = cell(MASTER, row, "BR");
  if (want !== undefined) assertClose(total, round ? roundedTotal : want, `${label} 第${row}行 BR`);
}

for (const { build, blockStart: s } of styles) {
  const doc = build();
  const r = computeStyle(doc);
  const tag = doc.artNo;

  test(`${tag} 每箱件数、分数箱数与每色每码数量`, () => {
    assertClose(r.perBox, cell(MASTER, s + 2, "R"), `${tag} 每箱件数 R${s + 2}`);
    r.packings.forEach((p, i) => {
      const row0 = s + PACKING_ROW[i];
      assertClose(p.boxes, cell(MASTER, row0, "AP"), `${tag} ${p.name} 箱数`);
      for (let c = 1; c <= 4; c++) checkSizeRow(row0 + c - 1, p.qty[c], `${tag} ${p.name} VAR.${c}`);
    });
  });

  test(`${tag} 非正配合计、胶袋/纸盒/订单总数、箱数`, () => {
    const freeSum = (pack, c) => {
      const out = {};
      for (const p of r.packings) {
        if (p.pack !== pack || p.mode !== "free") continue;
        for (const [size, v] of Object.entries(p.qty[c] || {})) out[size] = (out[size] || 0) + v;
      }
      return out;
    };
    for (let c = 1; c <= 4; c++) {
      checkSizeRow(s + 16 + c - 1, freeSum("bag", c), `${tag} PB胶袋非正配总数 VAR.${c}`);
      checkSizeRow(s + 32 + c - 1, freeSum("box", c), `${tag} PS纸盒非正配总数 VAR.${c}`);
      checkSizeRow(s + 36 + c - 1, r.bag.qty[c], `${tag} ${c}组胶袋总数`);
      checkSizeRow(s + 40 + c - 1, r.box.qty[c], `${tag} ${c}组纸盒总数`);
      checkSizeRow(s + 44 + c - 1, r.cut.qty[c], `${tag} ${c}组订单总数`);
    }
    assertClose(r.bag.boxes, cell(MASTER, s + 48, "AP"), `${tag} 胶袋箱数`);
    assertClose(r.box.boxes, cell(MASTER, s + 49, "AP"), `${tag} 纸盒箱数`);
    assertClose(r.totalBoxes, cell(MASTER, s + 50, "AP"), `${tag} 总箱数`);
    assertClose(r.bag.total, cell(MASTER, s + 48, "BR"), `${tag} 胶袋总数`);
    assertClose(r.box.total, cell(MASTER, s + 49, "BR"), `${tag} 纸盒总数`);
    assertClose(r.cut.total, cell(MASTER, s + 50, "BR"), `${tag} 全部订单总数`);
  });

  test(`${tag} 订单数与出运数`, () => {
    const pairs = [[s + 3, r.basis.all], [s + 4, r.basis.bag], [s + 5, r.basis.box]];
    r.colors.forEach((c) => pairs.push([s + 5 + c.idx, r.basis.color[c.idx]]));
    for (const [row, q] of pairs) {
      assertClose(q.order, cell(MASTER, row, "Z"), `${tag} 第${row}行 订单数`);
      assertClose(q.ship, cell(MASTER, row, "AA"), `${tag} 第${row}行 出运数`);
    }
  });

  test(`${tag} 物料各列（单耗、订料、用料、领料、金额、余欠）`, () => {
    const COLS = { orderUse: "W", confirmUse: "X", order: "Z", ship: "AA", unitCost: "AB", orderMat: "AC",
      useMat: "AD", picked: "AE", orderAmount: "AF", pickAmount: "AH", surplus: "AI" };
    r.materials.forEach((m, i) => {
      m.lines.forEach((line, j) => {
        const row = s + EXCEL_ROWS[i][j];
        const x = (col) => cell(MASTER, row, col);
        const { kind } = doc.materials[i];
        const price = Number(doc.materials[i].lines[j].price) || 0;
        // 订料数、用料数按单位取整或留两位小数（公斤、米留两位，个、套取整；按尺码订的 = 各码取整后相加），
        // 没填领料数时按它们估；金额、余欠跟着取整后的数算
        const rq = (v) => (roundsToInt(doc.materials[i]) ? Math.round(v) : Math.round(v * 100) / 100);
        const orderMat = line.bySize ? doc.sizes.reduce((t, size) => t + line.bySize[size], 0) : rq(x("AC"));
        const useMat = rq(x("AD"));
        const picked = !line.pickedDefault ? x("AE") : kind === "labor" ? 0 : kind === "packing" || kind === "print" ? useMat : orderMat;
        // 手填了领料数的行领料金额不受取整影响，照旧跟原表 AH 比（附加费用也一起核对）
        const pickAmount = line.pickedDefault ? picked * price + line.extraFee : x("AH");
        const want = { orderMat, useMat, picked, orderAmount: orderMat * price, pickAmount, surplus: picked - useMat };
        for (const [key, col] of Object.entries(COLS)) {
          if (x(col) === undefined) continue;
          assertClose(line[key], key in want ? want[key] : x(col), `${tag} 物料${i + 1}（第${row}行）${col}`);
        }
      });
    });
  });

  test(`${tag} 主标/尺码号按码订货`, () => {
    // 原表第 53–60 行：VAR.1 主标、VAR.1 尺码号、VAR.2 主标 …
    const labels = r.materials[3].lines, sizesLabel = r.materials[4].lines;
    labels.forEach((l, k) => checkSizeRow(s + 51 + k * 2, l.bySize, `${tag} VAR.${k + 1} 主标`, true));
    sizesLabel.forEach((l, k) => checkSizeRow(s + 52 + k * 2, l.bySize, `${tag} VAR.${k + 1} 尺码号`, true));
  });

  test(`${tag} 决算`, () => {
    const c = r.costing;
    // 没填领料数的按取整后的数估，领料金额跟原表差的那一点摊到每件上
    const diff = { fabric: 0, sewing: 0 };
    r.materials.forEach((m, i) => m.lines.forEach((line, j) => {
      const { kind } = doc.materials[i];
      if (kind in diff) diff[kind] += line.pickAmount - cell(MASTER, s + EXCEL_ROWS[i][j], "AH");
    }));
    const ship = r.basis.all.ship;
    const dFabric = diff.fabric / ship, dSewing = diff.sewing / ship;
    assertClose(c.bagExtras, cell(MASTER, s + 98, "AB"), `${tag} 胶袋包装/工费单件`);
    assertClose(c.boxExtras, cell(MASTER, s + 99, "AB"), `${tag} 纸盒包装/工费单件`);
    assertClose(c.fabricPerPc, cell(MASTER, s + 98, "AJ") + dFabric, `${tag} 面料成本`);
    assertClose(c.sewingPerPc, cell(MASTER, s + 98, "AK") + dSewing, `${tag} 车缝辅料成本`);
    assertClose(c.bagCost, cell(MASTER, s + 98, "Q") + dFabric + dSewing, `${tag} 胶袋决算`);
    assertClose(c.boxCost, cell(MASTER, s + 99, "Q") + dFabric + dSewing, `${tag} 纸盒决算`);
    if (c.estimated) throw new Error(`${tag} 面料领料都填了，不应标预估`);
  });
}

test("面料领料数没填时决算标预估，默认按订料数", () => {
  const doc = styles[0].build();
  doc.materials[0].lines[0].picked = null;
  const r = computeStyle(doc);
  const l = r.materials[0].lines[0];
  if (!r.costing.estimated) throw new Error("应标预估");
  assertClose(l.picked, l.orderMat, "默认领料 = 订料数");
});

test("领料分批：领料数、匹数、附加费用按批相加；每批金额 = 领料数 × 单价 + 附加费用；老数据当一批", () => {
  const doc = styles[0].build();
  const line = doc.materials[0].lines[0];
  const price = Number(line.price);
  line.batches = [
    { date: "2026-10-01", bolts: 10, picked: 200, extraFee: null },
    { date: "2026-10-09", bolts: 2, picked: 30.5, extraFee: 50 },
  ];
  const l = computeStyle(doc).materials[0].lines[0];
  assert.equal(l.pickedDefault, false);
  assertClose(l.picked, 230.5, "领料数合计");
  assertClose(l.bolts, 12, "实发匹数 = 各批匹数相加");
  assertClose(l.extraFee, 50, "附加费用合计");
  assertClose(l.batchAmounts[0], 200 * price, "第一批金额");
  assertClose(l.batchAmounts[1], 30.5 * price + 50, "第二批金额");
  assertClose(l.pickAmount, 230.5 * price + 50, "领料金额");

  line.batches = [{ date: "2026-10-01", bolts: 3, picked: null, extraFee: null }];
  const est = computeStyle(doc).materials[0].lines[0];
  assert.equal(est.pickedDefault, true, "一批领料数都没填：按订料数估");
  assertClose(est.picked, est.orderMat, "默认领料 = 订料数");

  assert.deepEqual(batchesOf({ bolts: 29, picked: 529.5, extraFee: null }), [{ date: "", bolts: 29, picked: 529.5, extraFee: null }]);
  assert.deepEqual(batchesOf({ bolts: null, picked: "", extraFee: undefined }), []);
  assert.deepEqual(batchesOf({ batches: [], picked: 5 }), [], "有 batches 就只认 batches");
});

test("没有色组时不报错，箱数为 0", () => {
  const doc = styles[0].build();
  doc.colors = [];
  const r = computeStyle(doc);
  assertClose(r.perBox, 0, "每箱件数");
  assertClose(r.totalBoxes, 0, "总箱数");
  assertClose(r.costing.bagCost, r.costing.bagExtras, "没有出运数时面料/辅料成本为 0");
});

// colNo 顺带验一下，免得列号换算错了整片测试都在比错格子
test("列号换算", () => {
  assertClose(colNo("AQ"), 43, "AQ");
  assertClose(colNo("BR"), 70, "BR");
});

test("码型分组覆盖全部 27 个尺码，每个尺码只在一个码型里", () => {
  const { SIZES, SIZE_GROUPS } = require("../shared/sizes");
  const grouped = SIZE_GROUPS.flatMap((g) => g.sizes);
  require("node:assert").deepEqual([...grouped].sort(), [...SIZES].sort());
});

test("面料公司单耗 = 净单耗 × (1 + 损耗率)，米/件；再 × 门幅 × 克重 ÷ 1000 就是订料单耗（公斤/件）", () => {
  const doc = styles[0].build();
  const i = doc.materials.findIndex((m) => m.kind === "fabric");
  const m = doc.materials[i];
  const l = computeStyle(doc).materials[i].lines[0];
  assertClose(l.companyUse, m.netUse * (1 + m.lossRate), "公司单耗");
  assertClose(l.companyUse * m.width * m.gsm / 1000, l.orderUse, "公司单耗 × 门幅 × 克重 ÷ 1000");
  assert.equal(m.unit, "公斤");
  assertClose(Math.round(l.order * l.companyUse * m.width * m.gsm / 1000 * 100) / 100, l.orderMat,
    "订料数 = 订单数 × 公司单耗 × 门幅 × 克重 ÷ 1000，公斤留两位小数");
});

test("单位是米、码的面料不折公斤：订料数 = 订单数 × 公司单耗，跟门幅、克重填什么没关系", () => {
  const doc = styles[0].build();
  const i = doc.materials.findIndex((m) => m.kind === "fabric");
  const m = Object.assign(doc.materials[i], { netUse: 1.5, lossRate: 0.05, confirmUse: null });
  const run = (o) => { Object.assign(m, o); return computeStyle(doc).materials[i].lines[0]; };
  for (const unit of ["米", "码", " M ", "yds"]) {
    for (const size of [{ width: 1.45, gsm: 95 }, { width: 1, gsm: 1000 }, { width: null, gsm: null }]) {
      const l = run({ unit, ...size });
      assertClose(l.orderUse, 1.575, `${unit} 订料单耗`);
      assertClose(l.confirmUse, 1.575, `${unit} 确认单耗默认`);
      assertClose(l.orderMat, Math.round(l.order * 1.575 * 100) / 100, `${unit} 订料数`);
    }
  }
  assertClose(run({ unit: "公斤", width: 1.85, gsm: 126 }).orderUse, 1.575 * 1.85 * 126 / 1000, "公斤照旧折");
  assertClose(run({ unit: "" }).orderUse, 1.575 * 1.85 * 126 / 1000, "没填单位照公斤算");
});

test("物料数量取整还是留两位小数：没动过按单位（公斤、米留两位，个、套、没见过的取整），「四舍五入」开关可以改；x.5 进一，浮点误差不会被舍掉", () => {
  assert.deepEqual(["公斤", "KG", "米", " 码 ", "个", "套", "条", "卷", ""].map(defaultRoundQty),
    [false, false, false, false, true, true, true, true, true]);
  const doc = styles[0].build();
  const c = computeStyle(doc);
  doc.materials.forEach((m, i) => {
    for (const l of c.materials[i].lines) {
      for (const v of [l.orderMat, l.useMat]) {
        if (roundsToInt(m)) assert.ok(Number.isInteger(v), `${m.name || m.label} ${m.unit} 取整`);
        else assertClose(Math.round(v * 100) / 100, v, `${m.name || m.label} ${m.unit} 两位小数`);
      }
    }
  });
  assert.ok(doc.materials.some((m) => !roundsToInt(m)) && doc.materials.some((m) => roundsToInt(m)), "样本里两种都有");

  const i = doc.materials.findIndex((m) => m.kind === "sewing" && !m.bySize && m.basis === "color");
  Object.assign(doc.materials[i], { netUse: 0.145, lossRate: 0 });
  doc.packings.forEach((p) => { p.mode = "free"; p.qty = {}; });
  doc.packings[0].qty = { 1: { [doc.sizes[0]]: 100 } }; // 100 件 × 0.145 = 14.5（浮点算出来是 14.499999999999998）
  assert.ok(roundsToInt(doc.materials[i]));
  assert.equal(computeStyle(doc).materials[i].lines[0].orderMat, 15, "14.5 → 15");
  doc.materials[i].roundQty = false; // 关掉四舍五入：留两位小数
  assert.equal(computeStyle(doc).materials[i].lines[0].orderMat, 14.5);
  doc.materials[i].netUse = 0.14567;
  assert.equal(computeStyle(doc).materials[i].lines[0].orderMat, 14.57);

  const f = doc.materials.findIndex((m) => m.kind === "fabric");
  assert.ok(!Number.isInteger(c.materials[f].lines[0].orderMat), "样本面料订料数有小数");
  doc.materials[f].roundQty = true; // 面料也能打开四舍五入
  assert.ok(Number.isInteger(computeStyle(doc).materials[f].lines[0].orderMat));
});

test("按尺码订货：数量按色组、全部、胶袋、纸盒订单都能用；各码取整后加起来 = 订料数，胶袋 + 纸盒 ≈ 全部订单（各自取整，最多差 1）", () => {
  const doc = styles[0].build();
  const i = doc.materials.findIndex((m) => m.bySize);
  const first = {};
  for (const basis of ["color", "all", "bag", "box"]) {
    doc.materials[i].basis = basis;
    const lines = computeStyle(doc).materials[i].lines;
    for (const l of lines) assertClose(doc.sizes.reduce((t, s) => t + l.bySize[s], 0), l.orderMat, `${basis} 各码合计 = 订料数`);
    first[basis] = lines[0].bySize;
  }
  assert.ok(doc.sizes.some((s) => first.box[s] > 0) && doc.sizes.some((s) => first.bag[s] > 0), "样本胶袋、纸盒订单都有数");
  for (const s of doc.sizes) {
    assert.ok(Number.isInteger(first.all[s]), `${s} 每码订料数是整数`);
    assert.ok(Math.abs(first.bag[s] + first.box[s] - first.all[s]) <= 1, `${s} 胶袋 + 纸盒 ≈ 全部订单`);
  }
});

test("实裁数、出运数：没改的格子照上一行带入（实裁照订单、出运照实裁）；出运数改了，出运数跟着变，订单数不动", () => {
  const doc = styles[0].build();
  for (const p of doc.packings) delete p.inQty; // 从没填实裁开始（样本里原表的加裁已经放进实裁）
  const base = computeStyle(doc);
  const k = base.packings.findIndex((p) => p.total > 0);
  const c = doc.colors[0].idx;
  const s = doc.sizes.find((x) => base.packings[k].qty[c][x] > 0);
  const q = base.packings[k].qty[c][s];
  assert.deepEqual(base.packings[k].shipEff, base.packings[k].qty);
  doc.packings[k].inQty = { [c]: { [s]: q - 2 } };
  doc.packings[k].shipQty = { [c]: { [s]: null } };
  let r = computeStyle(doc);
  assert.deepEqual(r.packings[k].inEff[c], { ...base.packings[k].qty[c], [s]: q - 2 });
  assert.equal(r.packings[k].shipEff[c][s], q - 2);
  assert.equal(r.colors[0].ship, base.colors[0].ship - 2);
  assert.equal(r.basis.all.ship, base.basis.all.ship - 2);
  assert.equal(r.basis.all.order, base.basis.all.order);
  doc.packings[k].shipQty = { [c]: { [s]: 0 } };
  r = computeStyle(doc);
  assert.equal(r.packings[k].shipEff[c][s], 0);
  assert.equal(r.packings[k].inEff[c][s], q - 2);
  assert.equal(r.colors[0].ship, base.colors[0].ship - q);
});

test("待填清单：照纸质表列出没填的（带跳过去的格子），填上就没了", () => {
  const doc = styles[0].build();
  const before = todoList(doc, computeStyle(doc)).map((x) => x.p);
  doc.factory = "";
  doc.colors[0].name = "";
  const i = doc.materials.findIndex((m) => m.kind === "fabric");
  doc.materials[i].supplier = "";
  doc.materials[i].lines[0].price = null;
  const now = todoList(doc, computeStyle(doc));
  const added = now.filter((x) => !before.includes(x.p));
  assert.deepEqual(added.map((x) => [x.step, x.p]), [
    ["basic", "factory"], ["qty", "colors.0.name"], ["mat", `materials.${i}.supplier`], ["mat", `materials.${i}.lines.0.price`],
  ]);
  assert.equal(added[2].m, i, "物料的带上第几条，跳过去先展开");
  const empty = todoList({ sizes: [], colors: [], packings: [], materials: [] }, computeStyle({ sizes: [], colors: [], packings: [], materials: [] }));
  assert.deepEqual(empty.map((x) => x.p), ["artNo", "modelNo", "factory", "#se-sizes", "#se-ratio", "#se-pk", "#se-mat-fabric"]);
});

test("使用库存（确认使用）：那批按库存单价算；领料数默认照旧但不少于已用；按码的按各批 sizes 记，没记的按订料各码比例分", () => {
  const doc = styles[0].build();
  const line = doc.materials[0].lines[0];
  line.batches = [];
  const base = computeStyle(doc).materials[0].lines[0];
  const price = Number(line.price);
  line.batches = [{ date: "2026-12-01", bolts: null, picked: 10, extraFee: null, src: "p1", use: true, price: 30 }];
  let l = computeStyle(doc).materials[0].lines[0];
  assert.equal(l.pickedDefault, true, "只有用库存的批次：领料数照默认估");
  assert.equal(l.used, 10);
  assertClose(l.picked, base.picked, "默认领料数不变");
  assertClose(l.batchAmounts[0], 300, "用库存那批按库存单价");
  assertClose(l.pickAmount, 300 + (base.picked - 10) * price, "用库存的 + 其余按单价");
  line.batches[0].picked = base.picked + 50;
  assertClose(computeStyle(doc).materials[0].lines[0].picked, base.picked + 50, "默认领料数不少于已用库存");
  line.batches.push({ date: "2026-12-02", bolts: null, picked: 5, extraFee: 2 });
  l = computeStyle(doc).materials[0].lines[0];
  assert.equal(l.pickedDefault, false);
  assertClose(l.pickAmount, (base.picked + 50) * 30 + 5 * price + 2);
  assert.equal(l.usedBySize, null);

  const i = doc.materials.findIndex((m) => m.bySize);
  const z = doc.materials[i].lines[0];
  z.batches = [
    { date: "2026-12-01", picked: 4, use: true, price: 0.1, src: "p1", sizes: [["S", "", 3], ["M", "", 1]] },
    { date: "2026-12-01", picked: 10, use: true, src: "p1" },
  ];
  const zl = computeStyle(doc).materials[i].lines[0];
  assert.equal(zl.used, 14);
  assert.equal(doc.sizes.reduce((n, s) => n + zl.usedBySize[s], 0), 14, "没按码记的按订料各码比例分，整数");
  assert.ok(zl.usedBySize.S >= 3 && zl.usedBySize.M >= 1);
});

test("实裁需要 = 订料单耗 × 实裁件数（实裁没改就跟订料数一样）；按码的每码各算", () => {
  const doc = styles[0].build();
  for (const p of doc.packings) delete p.inQty;
  const base = computeStyle(doc);
  base.materials.forEach((m) => m.lines.forEach((l) => {
    assertClose(l.inMat, l.orderMat, "实裁没改");
    if (l.bySize) assert.deepEqual(l.inBySize, l.bySize);
  }));
  const k = base.packings.findIndex((p) => p.total > 0 && p.pack === "bag");
  const c = doc.colors[0].idx;
  const s = doc.sizes.find((x) => base.packings[k].qty[c][x] > 2);
  doc.packings[k].inQty = { [c]: { [s]: base.packings[k].qty[c][s] - 2 } };
  const r = computeStyle(doc);
  assert.deepEqual([r.basis.color[c].in, r.basis.all.in, r.basis.bag.in], [base.basis.color[c].order - 2, base.basis.all.order - 2, base.basis.bag.order - 2]);
  const fab = r.materials[0].lines.find((l) => l.colorIdx === c);
  assertClose(fab.inMat, Math.round(fab.orderUse * (fab.order - 2) * 100) / 100, "面料按色组");
  assertClose(fab.orderMat, base.materials[0].lines.find((l) => l.colorIdx === c).orderMat, "订料数不变");
  const zi = doc.materials.findIndex((m) => m.bySize && m.basis === "color");
  const zl = r.materials[zi].lines.find((l) => l.colorIdx === c);
  assert.equal(zl.inBySize[s], Math.round((r.cut.qty[c][s] - 2) * zl.orderUse));
});

test("使用库存后订料数（采购数）、订料金额减掉已用库存，跟采购合同一样；没用库存不变", () => {
  const doc = styles[0].build();
  const line = doc.materials[0].lines[0];
  line.batches = [];
  const base = computeStyle(doc).materials[0].lines[0];
  assert.equal(base.buyMat, base.orderMat);
  line.batches = [{ date: "2026-12-01", bolts: null, picked: 4.26, extraFee: null, src: "p1", use: true, price: 30 }];
  const l = computeStyle(doc).materials[0].lines[0];
  assert.equal(l.orderMat, base.orderMat, "算出来的需要不变");
  assertClose(l.buyMat, Math.round((base.orderMat - 4.26) * 100) / 100);
  assertClose(l.orderAmount, l.buyMat * Number(line.price), "订料金额按扣掉库存的数");
  line.batches[0].picked = base.orderMat + 100;
  assert.equal(computeStyle(doc).materials[0].lines[0].buyMat, 0, "不小于 0");
});

test("包装 / 印绣花行上的附加费用摊到每件出运，进胶袋 / 纸盒决算和成本项", () => {
  const doc = styles[0].build();
  const i = doc.materials.findIndex((m) => m.kind === "packing" && m.inBagCost && m.inBoxCost);
  const base = computeStyle(doc).costing;
  doc.materials[i].lines[0].fee = 600;
  const c = computeStyle(doc).costing;
  const per = 600 / c.ship;
  assertClose(c.bagCost, base.bagCost + per, "胶袋决算");
  assertClose(c.boxCost, base.boxCost + per, "纸盒决算");
  assertClose(c.items.find((it) => it.i === i).fee, per, "成本项附加费用");
});

test("待填：工费不单独要供应商（跟服装工厂走），服装工厂没填才算", () => {
  const doc = require("./fixtures/fw2728-docs").styles[0].build();
  doc.materials.filter((m) => m.kind === "labor").forEach((m) => { m.supplier = ""; });
  const labels = (d) => todoList(d, computeStyle(d)).map((x) => x.label);
  assert.ok(!labels(doc).some((l) => /工费.*供应商/.test(l)));
  doc.factory = "";
  assert.ok(labels(doc).includes("服装工厂"));
});

test("退库不减货号实发、成本，再发出去不重复加；没发完的、改过退库的、用别的单库存的都对", () => {
  const picked = (batches) => {
    const doc = styles[0].build();
    doc.materials[0].lines[0].batches = batches.map(([q, o]) => ({ date: "2026-12-01", bolts: null, picked: q, extraFee: null, ...o }));
    return computeStyle(doc).materials[0].lines[0].picked;
  };
  const got = { ref: 100, po: "p1" }, ret = { ret: true, no: "退-1" }, man = { man: 2, po: "p1" };
  assertClose(picked([[100, got], [-20, ret]]), 100, "退了没再发");
  assertClose(picked([[100, got], [-20, ret], [20, man]]), 100, "退了又发");
  assertClose(picked([[100, got], [5, man], [-6, ret]]), 100, "再发后改过退库（退库排到了后面）");
  assertClose(picked([[60, got], [40, man], [-10, ret]]), 100, "先分两家发完，第二家退回来");
  assertClose(picked([[60, got], [-30, ret]]), 60, "没发完的只算发过的");
  assertClose(picked([[100, {}], [-20, ret]]), 100, "老数据没有带入数");
  // 退回来又冲掉的（退回供应商）：成本要减
  const cut = (n) => ({ ...ret, cut: n });
  assertClose(picked([[100, got], [-20, cut(20)]]), 80, "退的全冲掉");
  assertClose(picked([[100, got], [-20, cut(5)], [15, man]]), 95, "冲掉 5，别的又发出去");
  assertClose(picked([[100, got], [-20, cut(20)], [20, { ref: 20, po: "p1", rb: 1 }]]), 100, "供应商补来 20，成本回来");
  assertClose(picked([[100, got], [-20, ret], [7, { use: true, price: 1, src: "p2" }]]), 107, "用别的单库存的照加");
});
