"use strict";
// 三张表和总表的版式内容，跟 FW2728 原表逐格核对。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { computeStyle } = require("../shared/calc");
const { buildStyleSheets, buildMasterSheet } = require("../server/sheets");
const { cell, colNo, assertClose, compareSheet, isFormulaResidue, isEmpty } = require("./helpers/expected");
const { styles, EXCEL_ROWS } = require("./fixtures/fw2728-docs");

const CONTRACT = { contractNo: "FW2728订单", salesperson: "李婧" };
const asSheet = (grid) => ({ get: grid.get, cells: grid.toJSON().cells });

for (const { build, sheetPrefix } of styles) {
  const doc = build();
  // 原表订单表 6 种分数都列着（没用的是 0），逐格比时全当用到
  doc.packings.forEach((p) => { p.used = true; });
  const ctx = { contract: CONTRACT, doc, computed: computeStyle(doc) };
  const [fabric, order, mark] = buildStyleSheets(ctx, { minColors: 4 }); // 原表固定 4 个色组

  // 面料表不要确认单耗那列、不留空行：表头照原表去掉那列；有料的行跟原表那几行一样（单位挪到第 9 列）
  test(`${doc.artNo} 面料表：去掉确认单耗、空行，有料的行照原表`, () => {
    const name = `${sheetPrefix}面料表`, J = fabric.toJSON();
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => fabric.get(6, c)), ["配色", "部位", "色组", "物料", "颜色", "有效门幅", "面料克重", "公司单耗", "单位"]);
    const want = [];
    for (let r = 7; cell(name, r, 3) !== undefined && /^VAR/.test(String(cell(name, r, 3))); r++) {
      if (cell(name, r, 4) === undefined || isEmpty(cell(name, r, 4)) || isFormulaResidue(cell(name, r, 4))) continue; // 原表空行是公式留下的 0、-0.05
      want.push([2, 3, 4, 5, 8].map((c) => cell(name, r, c)).concat([cell(name, r, 10)]));
    }
    const got = [];
    for (let r = 7; /^VAR/.test(String(fabric.get(r, 3) || "")); r++) got.push([2, 3, 4, 5, 8, 9].map((c) => fabric.get(r, c)));
    assert.ok(want.length > 0);
    assert.equal(got.length, want.length, "没有空行");
    got.forEach((row, i) => row.forEach((v, k) => assertClose(v, want[i][k], `第${i + 1}行 第${k + 1}个`)));
    assert.ok(!J.cells.some((c) => c.v === "确认单耗"));
  });
  test(`${doc.artNo} 订单表逐格一致`, () => compareSheet(asSheet(order), `${sheetPrefix}订单表`, 11));
  test(`${doc.artNo} 唛头表逐格一致`, () => compareSheet(asSheet(mark), `${sheetPrefix}唛头表`, 11));
}

test("总表：两个货号的右半边数量、左半边订单/物料/决算跟原表一致", () => {
  const items = styles.map(({ build }) => {
    const doc = build();
    return { contract: CONTRACT, doc, computed: computeStyle(doc) };
  });
  const g = buildMasterSheet(items);
  const MASTER = "物料明细总表";
  const same = (r, c, label) => {
    const want = cell(MASTER, r, c);
    const ours = g.get(r, c);
    if (want === undefined || (isEmpty(ours) && isFormulaResidue(want))) return;
    assertClose(ours, want, `${label} 第${r}行 ${c}`);
  };

  // 表头
  for (let c = 1; c <= 70; c++) {
    const want = cell(MASTER, 1, c);
    if (want !== undefined) assert.equal(String(g.get(1, c)), String(want), `表头第${c}列`);
  }

  // 物料数量四舍五入了（跟原表的数核对在 calc.test.js）：这几格查「写的是算出来的那个数」，位置还是照原表有值的格子
  const computedAt = (r, c, v, label) => {
    const want = cell(MASTER, r, c);
    if (want === undefined || (isEmpty(g.get(r, c)) && isFormulaResidue(want))) return;
    assertClose(g.get(r, c), v, `${label} 第${r}行 ${c}`);
  };
  const LINE_KEYS = { AC: "orderMat", AD: "useMat", AE: "picked", AF: "orderAmount", AH: "pickAmount" };

  styles.forEach(({ blockStart: s }, i) => {
    const tag = items[i].doc.artNo;
    const { computed } = items[i];
    // 右半边 AM..BR：配比、各分数、汇总（第 s..s+50 行）；主标/尺码号按码订货（s+51..s+58）每码取整
    for (let r = s; r <= s + 50; r++) for (let c = colNo("AP"); c <= colNo("BR"); c++) same(r, c, `${tag} 右半边`);
    for (let r = s + 51; r <= s + 58; r++) {
      let total = 0;
      for (let c = colNo("AP"); c < colNo("BR"); c++) {
        const want = cell(MASTER, r, c);
        if (typeof want !== "number" || (isEmpty(g.get(r, c)) && isFormulaResidue(want))) { same(r, c, `${tag} 按码订货`); continue; }
        total += Math.round(want);
        assertClose(g.get(r, c), Math.round(want), `${tag} 按码订货 第${r}行 ${c}`);
      }
      computedAt(r, colNo("BR"), total, `${tag} 按码订货合计`);
    }
    for (let r = s; r <= s + 50; r++) same(r, colNo("AO"), `${tag} 分数名称`);
    // 左半边表头 10 行
    for (let r = s; r < s + 10; r++) for (const col of ["C", "J", "O", "R", "S", "Z", "AA", "AI"]) same(r, colNo(col), `${tag} 表头`);
    // 物料行（主标、尺码标在原表是交错排的，我们按物料排，不比位置）
    EXCEL_ROWS.forEach((offsets, mi) => {
      if (mi === 3 || mi === 4) return;
      offsets.forEach((off, k) => {
        for (const col of ["J", "K", "N", "O", "P", "Q", "S", "V", "W", "X", "Y", "Z", "AA", "AB", "AC", "AD", "AE", "AF", "AH"]) {
          if (LINE_KEYS[col]) computedAt(s + off, colNo(col), computed.materials[mi].lines[k][LINE_KEYS[col]], `${tag} 物料${mi + 1}`);
          else same(s + off, colNo(col), `${tag} 物料${mi + 1}`);
        }
      });
    });
    // 决算
    const cost = computed.costing;
    [[s + 98, cost.bagCost], [s + 99, cost.boxCost]].forEach(([r, total]) => {
      for (const col of ["J", "Z", "AA", "AB"]) same(r, colNo(col), `${tag} 决算`);
      computedAt(r, colNo("Q"), total, `${tag} 决算`);
      computedAt(r, colNo("AJ"), cost.fabricPerPc, `${tag} 决算`);
      computedAt(r, colNo("AK"), cost.sewingPerPc, `${tag} 决算`);
    });
  });
});

test("隐藏列跟原表一样：总表藏 H/I 标记列和没用到的尺码列；订单表、唛头表藏没用到的尺码空列", () => {
  const items = styles.map(({ build }) => {
    const doc = build();
    return { contract: CONTRACT, doc, computed: computeStyle(doc) };
  });
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  // 原表 FW2728：H..I、AQ..BG、BM..BQ 是隐藏的，只露出 XS..XL 和合计
  assert.deepEqual(buildMasterSheet(items).toJSON().hidden, [8, 9, ...range(43, 59), ...range(65, 69)]);
  const [, order, mark] = buildStyleSheets(items[0]);
  assert.deepEqual(order.toJSON().hidden, [8, 9, 10]);
  assert.deepEqual(mark.toJSON().hidden, [10]);
});

test("订单表只列这个货号用到的分数，按顺序编号", () => {
  const doc = styles[0].build(); // 只有意大利胶袋正配、意大利纸盒正配有数
  const order = buildStyleSheets({ contract: CONTRACT, doc, computed: computeStyle(doc) }, { minColors: 4 })[1];
  const titles = order.toJSON().cells.filter((c) => c.c === 10 && /^分数/.test(String(c.v))).map((c) => [c.r, c.v]);
  assert.deepEqual(titles, [[30, "分数（1）"], [37, "分数（2）"]]);
  assert.equal(order.get(37, 1), "意大利纸盒正配AS");
});

test("导出的三张表不足 4 个色组不留空位：2 个色组就 2 块 / 2 行", () => {
  const doc = styles[0].build();
  const computed = computeStyle(doc);
  const [fabric, order, mark] = buildStyleSheets({ contract: CONTRACT, doc, computed });
  const fabricLabels = fabric.toJSON().cells.filter((c) => c.c === 1 && /色组$/.test(String(c.v))).map((c) => c.v);
  assert.deepEqual(fabricLabels, ["第1色组", "第2色组"]);
  // 订单表每块 5 行（标题 + 表头 + 2 色 + 合计）：裁剪总数在第 7 行，分数（1）在第 22 行
  assert.equal(order.get(7, 1), "裁剪总数");
  assert.equal(order.get(8 + 2, 1), "VAR.2：");
  assert.equal(order.get(8 + 3, 1), "合计数");
  assert.equal(order.get(22, 1), "意大利胶袋正配AB");
  assert.ok(!order.toJSON().cells.some((c) => c.v === "VAR.3："));
  // 唛头表箱贴：表头 + 2 色 + QTY
  assert.equal(mark.get(22, 3), "VAR 2");
  assert.equal(mark.get(23, 3), "QTY");
  assert.equal(mark.get(23, 5), computed.perBox);
});

test("6 个色组：三张表、总表往下加行，数量照样对", () => {
  const doc = styles[0].build();
  doc.colors = [1, 2, 3, 4, 5, 6].map((idx) => ({ idx, name: `C${idx}`, ratio: { XS: 1, S: 1 } }));
  doc.materials = doc.materials.filter((m) => m.basis !== "color");
  const computed = computeStyle(doc);
  const ctx = { contract: CONTRACT, doc, computed };
  const [fabric, order, mark] = buildStyleSheets(ctx);
  assert.ok(!fabric.toJSON().cells.some((c) => /^第\d+色组$/.test(String(c.v))), "没有面料的色组不出");
  // 订单表每块 9 行（标题 + 表头 + 6 色 + 合计）：裁剪总数在第 11 行，第 6 色在第 18 行
  assert.equal(order.get(11, 1), "裁剪总数");
  assert.equal(order.get(18, 1), "VAR.6：");
  assert.equal(order.get(18, 3 + doc.sizes.indexOf("XS")), computed.cut.qty[6].XS);
  assert.equal(mark.get(26, 4), "C6");
  assert.equal(mark.get(27, 3), "QTY");
  const master = buildMasterSheet([ctx]);
  assert.equal(master.get(2 + 5 + 6, 10), "6组订单");
});

test("总表：标准 27 个以外的新尺码接在后面，合计列跟着往后挪", () => {
  const doc = styles[0].build();
  doc.sizes = [...doc.sizes, "XXXL"];
  doc.colors[0].ratio.XXXL = 3;
  const ctx = { contract: CONTRACT, doc, computed: computeStyle(doc) };
  const g = buildMasterSheet([ctx]);
  assert.equal(g.get(1, colNo("BR")), "XXXL");
  assert.equal(g.get(1, colNo("BS")), "合计");
  assert.equal(g.get(2, colNo("BR")), 3);
  assert.equal(g.get(2, colNo("BS")), 11);
});

/** 总表导出再读回来的第一个货号 */
function roundTrip(doc) {
  const { parseMasterSheet } = require("../server/importers/master-sheet-parser");
  const g = buildMasterSheet([{ contract: CONTRACT, doc, computed: computeStyle(doc) }]);
  const rows = new Map();
  for (const c of g.toJSON().cells) {
    if (!rows.has(c.r)) rows.set(c.r, new Map());
    rows.get(c.r).set(c.c, { v: c.v });
  }
  return parseMasterSheet({ header: rows.get(1) || new Map(), rows }).styles[0];
}

test("系统导出的总表再导入：按箱数算的料（卡扣、图片吊牌）还是按箱数，不变成按件；面料成分也读回来", () => {
  const doc = styles[0].build();
  const pack = doc.materials.find((m) => m.kind === "packing" && m.basis === "all" && !m.bySize);
  Object.assign(pack, { name: "塑料夹子", basis: "pack", netUse: 2, confirmUse: null });
  const back = roundTrip(doc), clip = back.materials.find((m) => m.name === "塑料夹子");
  assert.deepEqual([clip.basis, clip.netUse], ["pack", 2]);
  assert.ok(doc.composition);
  assert.equal(back.composition, doc.composition, "洗标那行写着面料成分");
});

test("系统导出的总表再导入：米、码的面料单位、门幅、克重、单耗、损耗、订料数都不变", () => {
  for (const unit of ["米", "码", "公斤"]) {
    const doc = styles[0].build();
    const fab = doc.materials.filter((m) => m.kind === "fabric");
    fab.forEach((m) => Object.assign(m, { unit, width: 1.45, gsm: 95, netUse: 1.5, lossRate: 0.05, confirmUse: null }));
    const back = roundTrip(doc), got = back.materials.filter((m) => m.kind === "fabric");
    assert.ok(got.length);
    for (const m of got) assert.deepEqual([m.unit, m.width, m.gsm, m.netUse, m.lossRate, m.confirmUse], [unit, 1.45, 95, 1.5, 0.05, null]);
    const sum = (d) => computeStyle(d).materials.flatMap((x, i) => (d.materials[i].kind === "fabric" ? x.lines : [])).reduce((t, l) => t + l.orderMat, 0);
    assert.ok(Math.abs(sum(back) - sum(doc)) < 0.005, unit);
  }
});

test("系统导出的总表再导入：物料多到一个货号占两块也全读进来", () => {
  const doc = styles[0].build();
  const sew = doc.materials.find((m) => m.kind === "sewing");
  for (let k = 0; k < 60; k++) doc.materials.push({ ...sew, id: `x${k}`, name: `多出来的辅料${k}`, lines: sew.lines.map((l) => ({ ...l, batches: [] })) });
  const s = roundTrip(doc);
  const names = new Set(s.materials.map((m) => m.name));
  for (let k = 0; k < 60; k++) assert.ok(names.has(`多出来的辅料${k}`), `第 ${k} 条没读进来`);
});

test("订单表：没有纸盒的货号不出「纸盒总数」那块，下面的分数块接着往上排", () => {
  const { buildOrderSheet } = require("../server/sheets/order-sheet");
  const doc = styles[0].build();
  const computed = computeStyle(doc);
  const texts = (g) => g.toJSON().cells.filter((c) => c.c === 1 && typeof c.v === "string").map((c) => c.v);
  assert.ok(texts(buildOrderSheet({ doc, computed })).includes("纸盒总数"));
  const noBox = { ...computed, box: { ...computed.box, boxes: 0, qty: Object.fromEntries(Object.keys(computed.box.qty).map((k) => [k, {}])) } };
  const t = texts(buildOrderSheet({ doc, computed: noBox }));
  assert.ok(!t.includes("纸盒总数") && t.includes("胶袋总数"));
  const rowOf = (g, v) => g.toJSON().cells.find((c) => c.c === 1 && c.v === v).r;
  assert.equal(rowOf(buildOrderSheet({ doc, computed: noBox }), "胶袋总数") + doc.colors.length + 3, rowOf(buildOrderSheet({ doc, computed: noBox }), computed.packings.find((p) => p.total > 0).name));
});
