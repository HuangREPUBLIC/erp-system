"use strict";
// 核心计算跟 FW2728 原表逐格核对：总表右半边（分数、汇总、尺码标）、左半边（订单/出运数、物料各列）、决算。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { computeStyle, batchesOf } = require("../shared/calc");
const { cell, colNo, assertClose } = require("./helpers/expected");
const { styles, EXCEL_ROWS } = require("./fixtures/fw2728-docs");

const MASTER = "物料明细总表";
const SIZE_COLS = { XS: "BH", S: "BI", M: "BJ", L: "BK", XL: "BL" };

// 右半边：每种分数的 4 行（按色组）在货号块里的起始偏移，顺序同合同默认 6 种分数
const PACKING_ROW = [4, 8, 12, 20, 24, 28];

/** 右半边一行：对比每个尺码和合计 BR；只比原表有值的格子（空色组原表是 0，也会比） */
function checkSizeRow(row, qtyBySize, label) {
  let total = 0;
  for (const [size, col] of Object.entries(SIZE_COLS)) {
    const v = (qtyBySize && qtyBySize[size]) || 0;
    total += v;
    const want = cell(MASTER, row, col);
    if (want !== undefined) assertClose(v, want, `${label} 第${row}行 ${col}`);
  }
  const want = cell(MASTER, row, "BR");
  if (want !== undefined) assertClose(total, want, `${label} 第${row}行 BR`);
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
        for (const [key, col] of Object.entries(COLS)) {
          const want = cell(MASTER, row, col);
          if (want === undefined) continue;
          assertClose(line[key], want, `${tag} 物料${i + 1}（第${row}行）${col}`);
        }
      });
    });
  });

  test(`${tag} 主标/尺码号按码订货`, () => {
    // 原表第 53–60 行：VAR.1 主标、VAR.1 尺码号、VAR.2 主标 …
    const labels = r.materials[3].lines, sizesLabel = r.materials[4].lines;
    labels.forEach((l, k) => checkSizeRow(s + 51 + k * 2, l.bySize, `${tag} VAR.${k + 1} 主标`));
    sizesLabel.forEach((l, k) => checkSizeRow(s + 52 + k * 2, l.bySize, `${tag} VAR.${k + 1} 尺码号`));
  });

  test(`${tag} 决算`, () => {
    const c = r.costing;
    assertClose(c.bagExtras, cell(MASTER, s + 98, "AB"), `${tag} 胶袋包装/工费单件`);
    assertClose(c.boxExtras, cell(MASTER, s + 99, "AB"), `${tag} 纸盒包装/工费单件`);
    assertClose(c.fabricPerPc, cell(MASTER, s + 98, "AJ"), `${tag} 面料成本`);
    assertClose(c.sewingPerPc, cell(MASTER, s + 98, "AK"), `${tag} 车缝辅料成本`);
    assertClose(c.bagCost, cell(MASTER, s + 98, "Q"), `${tag} 胶袋决算`);
    assertClose(c.boxCost, cell(MASTER, s + 99, "Q"), `${tag} 纸盒决算`);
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
  assertClose(l.order * l.companyUse * m.width * m.gsm / 1000, l.orderMat, "订料数 = 订单数 × 公司单耗 × 门幅 × 克重 ÷ 1000");
});

test("按尺码订货：数量按色组、全部、胶袋、纸盒订单都能用；各码加起来 = 订料数，胶袋 + 纸盒 = 全部订单", () => {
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
  for (const s of doc.sizes) assertClose(first.bag[s] + first.box[s], first.all[s], `${s} 胶袋 + 纸盒 = 全部订单`);
});
