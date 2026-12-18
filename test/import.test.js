"use strict";
// 导入老 Excel：解析结果跟手工整理的样本一致；预览 → 确认建合同和货号；重复导入跳过。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { readWorkbook } = require("../server/importers/workbook-reader");
const { parseMasterSheet, extraCutToCut } = require("../server/importers/master-sheet-parser");
const { computeStyle } = require("../shared/calc");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { cell, assertClose } = require("./helpers/expected");
const { startApp, OPERATOR } = require("./helpers/app");

const MINI = fs.readFileSync(path.join(__dirname, "fixtures", "fw2728-mini.xlsx"));

/** 只留录入内容，去掉系统字段，方便跟样本比 */
function comparable(doc) {
  return {
    seq: doc.seq, category: doc.category, artNo: doc.artNo, modelNo: doc.modelNo, modelName: doc.modelName,
    fabricDesc: doc.fabricDesc, factory: doc.factory, patternMaker: doc.patternMaker, composition: doc.composition,
    sizes: doc.sizes, colors: doc.colors,
    packings: doc.packings.map((p) => ({ name: p.name, target: p.target, qty: p.qty, inQty: p.inQty })),
    materials: doc.materials.map(({ id: _id, ...m }) => m),
  };
}

let parsed;
before(async () => { parsed = parseMasterSheet(await readWorkbook(MINI)); });

test("解析出两个货号，录入内容跟手工整理的样本完全一致", () => {
  assert.deepEqual(parsed.styles.map((s) => s.artNo), ["FA10130", "FA10131"]);
  FIXTURES.forEach(({ build }, i) => {
    assert.deepEqual(comparable(parsed.styles[i]), comparable(build()), `${build().artNo} 不一致`);
  });
});

test("解析结果直接算，决算跟原表一样", () => {
  const c = computeStyle(parsed.styles[1]).costing;
  assertClose(c.bagCost, cell("物料明细总表", 200, "Q"), "FA10131 胶袋决算");
  assertClose(c.boxCost, cell("物料明细总表", 201, "Q"), "FA10131 纸盒决算");
});

test("老表的加裁放进胶袋分数的实裁：按各码件数比例分，取整差的给小数最大的码，总数不变", () => {
  const doc = extraCutToCut({
    sizes: ["S", "M", "L"],
    colors: [{ idx: 1, name: "A", ratio: {}, extraCut: 2 }],
    packings: [
      { name: "纸盒", pack: "box", mode: "free", target: 0, qty: { 1: { S: 3, M: 3, L: 3 } } },
      { name: "胶袋", pack: "bag", mode: "free", target: 0, qty: { 1: { S: 1, M: 2, L: 1 } } },
    ],
  });
  assert.equal("extraCut" in doc.colors[0], false);
  assert.equal(doc.packings[0].inQty, undefined, "纸盒不动");
  assert.deepEqual(doc.packings[1].inQty, { 1: { S: 2, M: 3 } }, "M 按比例 +1，剩的 1 件给 S（S、L 一样大，先到先得）");
  assert.equal(computeStyle(doc).basis.all.ship, 9 + 4 + 2);
});

test("不是 Excel 的文件给出中文提示", async () => {
  await assert.rejects(() => readWorkbook(Buffer.from("not a zip")), /打不开/);
});

test("接口：预览 → 确认导入，建合同和两个货号；再导一次全部跳过", async () => {
  const t = await startApp();
  try {
    const op = await t.login(OPERATOR);
    const form = () => {
      const f = new FormData();
      f.append("file", new Blob([MINI]), "FW2728.xlsx");
      return f;
    };
    const pv = await t.api("POST", "/api/import/preview", form(), op);
    assert.equal(pv.status, 200, JSON.stringify(pv.body));
    assert.equal(pv.body.contractNo, "FW2728订单");
    assert.equal(pv.body.salesperson, "李婧");
    assert.deepEqual(pv.body.styles.map((s) => s.total), [4014, 4014]);

    const cm = await t.api("POST", "/api/import/commit", { token: pv.body.token }, op);
    assert.equal(cm.status, 200, JSON.stringify(cm.body));
    assert.deepEqual(cm.body.created, ["FA10130", "FA10131"]);

    const detail = (await t.api("GET", `/api/contracts/${cm.body.contractId}`, undefined, op)).body;
    assert.equal(detail.contract.salesperson, "李婧");
    assert.deepEqual(detail.styles.map((s) => s.artNo), ["FA10130", "FA10131"]);
    assertClose(detail.styles[0].bagCost, cell("物料明细总表", 100, "Q"), "FA10130 胶袋决算");

    // 同一个令牌不能用第二次
    assert.equal((await t.api("POST", "/api/import/commit", { token: pv.body.token }, op)).status, 400);

    const pv2 = await t.api("POST", "/api/import/preview", form(), op);
    assert.equal(pv2.body.contractExists, true);
    assert.deepEqual(pv2.body.styles.map((s) => s.exists), [true, true]);
    const cm2 = await t.api("POST", "/api/import/commit", { token: pv2.body.token }, op);
    assert.deepEqual(cm2.body.skipped, ["FA10130", "FA10131"]);

    const bad = new FormData();
    bad.append("file", new Blob(["x"]), "old.xls");
    assert.equal((await t.api("POST", "/api/import/preview", bad, op)).status, 400);
  } finally {
    await t.stop();
  }
});

test("总表瘦身：只留表头和有货号的块，空模板块整块丢掉", () => {
  const { trimMasterXml } = require("../server/importers/workbook-reader");
  const row = (r, attrs, inner) => `<row r="${r}"><c r="C${r}"${attrs}>${inner}</c><c r="D${r}"><v>1</v></c></row>`;
  const rows = [
    row(1, ' t="s"', "<v>9</v>"),
    row(2, ' t="s"', "<v>0</v>"), row(3, "", "<f>C2</f><v>0</v>"),   // 第一块：货号是共享字符串第 0 个，有用
    row(102, "", ""), row(103, "", "<f>C102</f><v>0</v>"),           // 第二块：空模板
    row(202, "", "<v>5</v>"), row(203, "", "<v>5</v>"),              // 第三块：数字货号，有用
  ];
  const xml = `<worksheet><sheetData>${rows.join("")}</sheetData><mergeCells/></worksheet>`;
  const out = trimMasterXml(Buffer.from(xml)).toString();
  const kept = [...out.matchAll(/<row r="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(kept, [1, 2, 3, 202, 203]);
  assert.ok(out.endsWith("</sheetData></worksheet>"));
});

test("找总表：名字带空格、前后多字、只有一张表都认；认不出返回 null", () => {
  const { findMaster } = require("../server/importers/workbook-reader");
  const s = (...names) => names.map((name) => ({ name, path: name }));
  assert.equal(findMaster(s("面料表", "物料明细总表")).name, "物料明细总表");
  assert.equal(findMaster(s("面料表", "物料明细总表 (2)")).name, "物料明细总表 (2)");
  assert.equal(findMaster(s("FW2728 物料 明细总表", "唛头")).name, "FW2728 物料 明细总表");
  assert.equal(findMaster(s("Sheet1")).name, "Sheet1");
  assert.equal(findMaster(s("Sheet1", "Sheet2")), null);
});

test("删掉两列（采购合同号、面料实发匹数）后按表头认列：供应商、名称、单价不串列", async () => {
  const book = await readWorkbook(MINI);
  // K、L 两列删掉，后面的往左挪两格
  const drop = (m) => new Map([...m].filter(([c]) => c !== 11 && c !== 12).map(([c, x]) => [c > 12 ? c - 2 : c, x]));
  const cut = parseMasterSheet({ header: drop(book.header), rows: new Map([...book.rows].map(([r, m]) => [r, drop(m)])) });
  assert.equal(cut.styles.length, parsed.styles.length);
  const pick = (s) => s.materials.map((m) => [m.kind, m.supplier, m.name, m.unit, m.netUse, m.lossRate, m.lines.map((l) => [l.price, l.color])]);
  cut.styles.forEach((s, i) => {
    assert.deepEqual(pick(s), pick(parsed.styles[i]));
    assert.deepEqual(s.colors, parsed.styles[i].colors);
    assert.deepEqual(s.packings, parsed.styles[i].packings);
  });
});

test("另一种表（分数表 + 面辅料明细）拼成老模板再导入：件数、面料门幅克重损耗、包装名、箱贴按箱数、工费", async () => {
  const ExcelJS = require("exceljs");
  const { linaToMaster } = require("../server/importers/lina-sheet");
  const wb = new ExcelJS.Workbook();
  const fen = wb.addWorksheet("分数表");
  fen.addRow(["系列", "货号", "款号", "款式", "面料", "品名", "中文颜色", "意大利颜色", "组色", "42/S", "44/M", "订单数", "出运数", "工厂"]);
  const f = (label, k, s, m, q, ship) => fen.addRow(["女装普码", "T1", "M1", "款", "汗布", label, "", k === "VAR1" ? "PANNA" : "", k, s, m, q, ship, "甲厂"]);
  f("配比", "VAR1", 1, 1, 2);
  f("胶袋正AB", "VAR1", 10, 10, 20);
  f("意大利胶袋非PB", "VAR1", 1, null, 1);
  f("合计组色", "VAR1", 11, 10, 21, 21);
  f("胶袋总合计", "VAR1&2&3&4", 11, 10, 21, 21);
  f("订单总合计", "VAR1&2&3&4", 11, 10, 21, 21);
  fen.addRow(["系列", "货号"]); // 表中间重复的表头
  const mx = wb.addWorksheet("面辅料明细");
  mx.addRow(["货号", "大类", "类别", "部位", "组色", "品名", "颜色", "单位", "技术单耗", "毛幅宽", "克重", "损耗", "订货单耗", "确认单耗", "订单数", " 单价 ", "染费", "供应商", "合同号（备注栏）"]);
  mx.addRow(["T1", "面料", "汗布", "大身", "VAR1", "40S汗布", "白", "公斤", 0.5, 1.5, 0.2, 1.05, 0.1575, 0.16, 21, 40, 5, "布厂", "ML001"]);
  mx.addRow(["T1", "绣印花", "印花", "", "VAR1", "胸前印花", "", "件", 1, 1, 1, 1, 1, 1, 21, 2, null, "印厂", ""]);
  mx.addRow(["T1", "包装辅料", "胶袋", "", "不分组色", "35*29", "透明", "个", 1, 1, 1, 1, 1, 1, 21, 0.9, null, "包装厂", ""]);
  mx.addRow(["T1", "包装辅料", "箱贴", "", "不分组色", "外箱贴", "", "套", 1, 1, 1, 1, 1, 1, 3, 0.1, null, "包装厂", ""]);
  mx.addRow(["T1P", "工费", "胶袋决算", "", "不分组色", "", "", "件", 1, 1, 1, 1, 1, 1, 21, 13, null, "", ""]);
  const book = await readWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.ok(book.lina, "认出是分数表 + 面辅料明细");
  const lina = linaToMaster(book.lina);
  const { styles, warnings } = parseMasterSheet(lina);
  assert.deepEqual([...lina.warnings, ...warnings], []);
  assert.equal(styles.length, 1);
  const [s] = styles;
  assert.equal(s.artNo, "T1");
  assert.deepEqual(s.sizes, ["42\\S", "44\\M"]);
  const c = computeStyle(s);
  assert.equal(c.cut.total, 21);
  const byName = Object.fromEntries(s.materials.map((m, i) => [m.name, { m, line: c.materials[i].lines[0] }]));
  const fab = byName["40S汗布"].m;
  assert.equal(fab.kind, "fabric");
  assert.equal(fab.width, 1.5);
  assert.equal(fab.gsm, 200);
  assert.equal(fab.lossRate, 0.05);
  assert.equal(fab.purchaseNo, "ML001");
  assert.equal(fab.lines[0].fee, 5);
  assert.equal(byName["胸前印花"].m.kind, "print");
  assert.equal(byName["胶袋35*29"].m.basis, "bag");
  assert.equal(byName["外箱贴"].line.orderMat, 3);
  assert.equal(byName["胶袋决算"].m.kind, "labor");
  assert.equal(byName["胶袋决算"].m.lines[0].price, 13);
});
