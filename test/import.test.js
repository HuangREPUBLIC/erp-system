"use strict";
// 导入老 Excel：解析结果跟手工整理的样本一致；预览 → 确认建合同和货号；重复导入跳过。
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const JSZip = require("jszip");
const { readWorkbook } = require("../server/importers/workbook-reader");
const { parseMasterSheet, extraCutToCut } = require("../server/importers/master-sheet-parser");
const { computeStyle } = require("../shared/calc");
const { styles: FIXTURES } = require("./fixtures/fw2728-docs");
const { cell, assertClose } = require("./helpers/expected");
const { startApp, OPERATOR, ADMIN } = require("./helpers/app");

const MINI = fs.readFileSync(path.join(__dirname, "fixtures", "fw2728-mini.xlsx"));

/** 只留录入内容，去掉系统字段，方便跟样本比 */
function comparable(doc) {
  return {
    seq: doc.seq, category: doc.category, artNo: doc.artNo, modelNo: doc.modelNo, modelName: doc.modelName,
    fabricDesc: doc.fabricDesc, factory: doc.factory, patternMaker: doc.patternMaker, composition: doc.composition,
    sizes: doc.sizes, colors: doc.colors,
    packings: doc.packings.map((p) => ({ name: p.name, target: p.target, qty: p.qty, inQty: p.inQty })),
    materials: doc.materials.map(({ id: _id, pics: _pics, ...m }) => m), // 图另有用例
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

test("只有胶袋的货号，工费的订单数公式指着「订单总数」：照 P/B 标记认成胶袋 / 纸盒，不当成全部订单", async () => {
  const book = await readWorkbook(MINI);
  const { colNo } = require("../server/sheets/common");
  const labor = [...book.rows.entries()].filter(([, row]) => /工费$/.test(String((row.get(colNo("J")) || {}).v)));
  assert.ok(labor.length);
  for (const [r, row] of labor) row.set(colNo("Z"), { v: 1, f: `Z${Math.floor((r - 2) / 100) * 100 + 2 + 3}` });
  for (const s of parseMasterSheet(book).styles) assert.deepEqual(s.materials.filter((m) => m.kind === "labor").map((m) => m.basis), ["bag", "box"], s.artNo);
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

test("后台导入：上传马上返回，轮询到读完；能取消；同一个人重新上传，上一次的停掉；别人看不到", async () => {
  const t = await startApp();
  try {
    const op = await t.login(OPERATOR);
    const form = () => { const f = new FormData(); f.append("file", new Blob([MINI]), "FW2728.xlsx"); return f; };
    const wait = async (id) => {
      for (let i = 0; i < 200; i++) {
        const v = (await t.api("GET", `/api/import/jobs/${id}`, undefined, op)).body;
        if (v.finished) return v;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("没读完");
    };
    const a = await t.api("POST", "/api/import/jobs", form(), op);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.ok(a.body.id && !a.body.finished && a.body.stage);
    const done = await wait(a.body.id);
    assert.equal(done.error, null);
    assert.deepEqual(done.result.styles.map((x) => x.artNo), ["FA10130", "FA10131"]);

    // 取消：停下来，结果是「已取消导入」
    const b = (await t.api("POST", "/api/import/jobs", form(), op)).body;
    assert.equal((await t.api("DELETE", `/api/import/jobs/${b.id}`, undefined, op)).status, 200);
    assert.equal((await wait(b.id)).error, "已取消导入");

    // 重新上传：上一次的被停掉，新的照样读完
    const c = (await t.api("POST", "/api/import/jobs", form(), op)).body;
    const d = (await t.api("POST", "/api/import/jobs", form(), op)).body;
    assert.equal((await wait(c.id)).error, "已取消导入");
    assert.equal((await wait(d.id)).result.styles.length, 2);

    const admin = await t.login(ADMIN);
    assert.equal((await t.api("GET", `/api/import/jobs/${d.id}`, undefined, admin)).status, 400, "别人的看不到");
  } finally {
    await t.stop();
  }
});

/** 照模板拼一份 xlsx：rows = 总表的行 XML */
async function bookOf(rows, sst = []) {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", '<workbook><sheets><sheet name="物料明细总表" r:id="r1"/></sheets></workbook>');
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file("xl/sharedStrings.xml", `<sst>${sst.map((t) => `<si>${t}</si>`).join("")}</sst>`);
  zip.file("xl/worksheets/sheet1.xml", `<worksheet><sheetData>${rows.join("")}</sheetData><rowBreaks/></worksheet>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

test("读总表：只要有货号的行，空模板行不要；公式、共享公式、富文本、错误值都认", async () => {
  const { rows, header } = await readWorkbook(await bookOf([
    '<row r="1"><c r="C1" t="s"><v>0</v></c></row>',
    '<row r="2" spans="1:70"><c r="C2" t="s"><v>1</v></c><c r="D2"><f>A1&gt;1</f><v>1.5</v></c><c r="E2"><f t="shared" si="0"/><v>3</v></c><c r="F2" s="4"/></row>',
    '<row r="3"><c r="C3"/><c r="D3" t="e"><v>#N/A</v></c><c r="E3" t="inlineStr"><is><r><t>甲</t></r><r><t>乙</t></r></is></c></row>', // 货号空着：算上一个货号的
    '<row r="4"/>',
    '<row r="5"><c r="C5"><f>C9</f><v>0</v></c><c r="D5"><v>9</v></c></row>', // 空模板
    '<row r="6"><c r="C6" t="str"><f>C9</f><v></v></c><c r="D6"><v>9</v></c></row>',
    '<row r="7"><c r="C7"><v>5</v></c></row>', // 数字货号
  ], ["<t>货号</t>", "<r><t>FA</t></r><r><t>1&amp;2</t></r><rPh><t>x</t></rPh>"]));
  assert.equal(header.get(3).v, "货号");
  assert.deepEqual([...rows.keys()], [2, 3, 7]);
  assert.deepEqual([...rows.get(2)], [[3, { v: "FA1&2", f: null }], [4, { v: 1.5, f: "A1>1" }], [5, { v: 3, f: null }]]);
  assert.deepEqual([...rows.get(3)], [[5, { v: "甲乙", f: null }]]);
});

test("货号格是空字符串的行还算上一个货号；文件坏了一段不导残缺的数据；只有一张表时不把它当面料表", async () => {
  const row = (r, art, v) => `<row r="${r}"><c r="C${r}" t="s"><v>${art}</v></c><c r="D${r}"><v>${v}</v></c></row>`;
  const book = await bookOf(['<row r="1"><c r="C1" t="s"><v>0</v></c></row>', row(2, 1, 5), row(3, 2, 6)], ["<t>货号</t>", "<t>FA1</t>", "<t></t>"]);
  assert.deepEqual([...(await readWorkbook(book)).rows.keys()], [2, 3]);

  // 总表那一段中间清零（下载没传完整就是这样），目录还在、照样能解压
  const bad = Buffer.from(MINI);
  const at = bad.indexOf("xl/worksheets/sheet1.xml") + 4000;
  bad.fill(0, at, at + 512);
  await assert.rejects(() => readWorkbook(bad), /文件内容读不出来/);

  const zip = await JSZip.loadAsync(book);
  zip.file("xl/workbook.xml", '<workbook><sheets><sheet name="FW27面料表" r:id="r1"/></sheets></workbook>');
  assert.deepEqual((await readWorkbook(await zip.generateAsync({ type: "nodebuffer" }))).head, { sps: new Map() });
});

test("实发匹数、单价填了负数：那一格空着并提示，不挡住整个文件", async () => {
  const book = await readWorkbook(MINI);
  const r = [...book.rows.keys()].find((n) => book.rows.get(n).get(10)?.v === "面料");
  book.rows.get(r).set(12, { v: -1, f: null });
  book.rows.get(r).set(17, { v: -3, f: null });
  const { styles, warnings } = parseMasterSheet(book);
  assert.deepEqual([styles[0].materials[0].lines[0].bolts, styles[0].materials[0].lines[0].price], [null, null]);
  assert.deepEqual(warnings.filter((w) => /负数/.test(w)), [`${styles[0].artNo}：第 ${r} 行单价是 -3，不能是负数，这格没导入`, `${styles[0].artNo}：第 ${r} 行实发匹数是 -1，不能是负数，这格没导入`]);
});

test("没有印绣花的货号，原表写的「无」「*****」占位行不导入；「无」但有单价的照样导入", async () => {
  const count = async (cells) => {
    const book = await readWorkbook(MINI);
    const r = [...book.rows.keys()].find((n) => book.rows.get(n).get(10)?.v === "面料");
    const row = book.rows.get(r);
    for (const c of [13, 17, 31, 33]) row.delete(c); // 品类、单价、领料数、附加费用
    for (const [c, v] of cells) row.set(c, { v, f: null });
    return parseMasterSheet(book).styles[0].materials.filter((m) => m.name === "无").length;
  };
  const none = [[10, "印绣花"], [15, "*****"], [16, "无"]];
  assert.equal(await count(none), 0);
  assert.equal(await count([...none, [17, 0]]), 0);
  assert.equal(await count([...none, [17, 2.5]]), 1);
});

test("按米、码订的面料：老表的订料单耗乘没乘门幅克重，都认出真的损耗率，不会变成 49%", async () => {
  const load = async (unit, width, gsm, use) => {
    const book = await readWorkbook(MINI);
    const r = [...book.rows.keys()].find((n) => book.rows.get(n).get(10)?.v === "面料");
    for (const [c, v] of [[20, width], [21, gsm], [22, 1.5], [23, use], [25, unit]]) book.rows.get(r).set(c, { v, f: null });
    return parseMasterSheet(book).styles[0].materials.find((m) => m.unit === unit).lossRate;
  };
  assertClose(await load("米", 1, 1000, 1.5 * 1.05), 0.05, "门幅 1、克重 1000 凑的");
  assertClose(await load("米", 1.45, 95, 1.5 * 1.05), 0.05, "没乘");
  assertClose(await load("米", 1.45, 1000, 1.5 * 1.45 * 1.03), 0.03, "乘了门幅");
  assertClose(await load("码", 1.45, 1500, 1.5 * 1.45 * 1.5 * 1.03), 0.03, "乘了门幅、克重");
  assertClose(await load("米", 1.45, 95, 1.5 * 1.45 * 0.095 * 1.03), 0.03, "乘了真克重，比净单耗还小");
  assertClose(await load("米", 1.45, 95, 1.5 * 1.5), 0.5, "哪样都不像的照原表");
});

/** 一格改成别的数（字）的 MINI，重新打包 */
async function miniWith(cells) {
  const zip = await JSZip.loadAsync(MINI), p = "xl/worksheets/sheet1.xml";
  let xml = await zip.file(p).async("string");
  for (const [ref, v] of Object.entries(cells)) {
    const cell = `<c r="${ref}"${typeof v === "string" ? ' t="str"' : ""}><v>${v}</v></c>`, was = xml;
    xml = xml.replace(new RegExp(`<c r="${ref}"(?:[^>]*/>|[^>]*>[\\s\\S]*?</c>)`), cell);
    if (xml === was) xml = xml.replace(new RegExp(`(<row [^>]*r="${ref.replace(/\D/g, "")}"[^>]*>[\\s\\S]*?)(</row>)`), `$1${cell}$2`);
  }
  zip.file(p, xml);
  const f = new FormData();
  f.append("file", new Blob([await zip.generateAsync({ type: "nodebuffer" })]), "x.xlsx");
  return f;
}

test("存不了的格子（字太长、门幅填成厘米、件数是负的、有小数）：预览时提示，那一格不要，整个文件照常导", async () => {
  const t = await startApp();
  try {
    const op = await t.login(OPERATOR);
    const book = await readWorkbook(MINI);
    const r = [...book.rows.keys()].find((n) => book.rows.get(n).get(10)?.v === "面料");
    const pv = await t.api("POST", "/api/import/preview", await miniWith({ F102: "长".repeat(300), [`T${r}`]: 150, AV2: 1.5, AW2: 33.000000000000007, AV10: -3 }), op);
    assert.equal(pv.status, 200, JSON.stringify(pv.body));
    const has = (re) => assert.equal(pv.body.warnings.filter((w) => re.test(w)).length, 1, `${re}\n${pv.body.warnings.join("\n")}`);
    has(/^FA10131：.+太长了（最多 \d+ 个字），只导入了前 \d+ 个字$/);
    has(/^FA10130：物料「.+」门幅太大了，这格没导入$/);
    has(/^FA10130：第 2 行 .+ 码是 1.5，按 2 导入$/);
    has(/^FA10130：意大利胶袋非正配PB VAR.1 .+不能为负数，这格没导入$/);
    const cm = await t.api("POST", "/api/import/commit", { token: pv.body.token }, op);
    assert.deepEqual([cm.status, cm.body.created], [200, ["FA10130", "FA10131"]], JSON.stringify(cm.body));
  } finally {
    await t.stop();
  }
});

test("系统导出的总表再导回来：希腊那两种已经删掉的，「总数」行不当成希腊的件数，也不加分数", async () => {
  const t = await startApp();
  try {
    const [op, admin] = [await t.login(OPERATOR), await t.login(ADMIN)];
    const four = (await t.api("GET", "/api/packings", undefined, op)).body.packings.filter((p) => !/希腊/.test(p.name));
    assert.equal((await t.api("PUT", "/api/packings", { packings: four }, admin)).status, 200);
    const load = async (buf, contractNo) => {
      const f = new FormData();
      f.append("file", new Blob([buf]), "x.xlsx");
      const pv = (await t.api("POST", "/api/import/preview", f, op)).body;
      const cm = await t.api("POST", "/api/import/commit", { token: pv.token, contractNo }, op);
      assert.equal(cm.status, 200, JSON.stringify(cm.body));
      return { id: cm.body.contractId, totals: pv.styles.map((s) => s.total) };
    };
    // 非正配填上数，导出的表右边就有「非正配总数」这些行
    const first = await load(Buffer.from(await (await miniWith({ AV10: 40, AV26: 30 })).get("file").arrayBuffer()), "RT1");
    const out = await t.api("GET", `/api/contracts/${first.id}/export?types=master`, undefined, op);
    const again = await load(out.body, "RT2");
    assert.deepEqual(again.totals, first.totals);
    assert.equal((await t.api("GET", "/api/packings", undefined, op)).body.packings.length, 4);
  } finally {
    await t.stop();
  }
});

test("文件里用到、包装管理里删掉了的分数：预览提示，确认时按原来的位置加回，件数一件不少", async () => {
  const t = await startApp();
  try {
    const [op, admin] = [await t.login(OPERATOR), await t.login(ADMIN)];
    const all = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
    const left = await t.api("PUT", "/api/packings", { packings: all.filter((p) => !/希腊/.test(p.name)) }, admin);
    assert.equal(left.status, 200, JSON.stringify(left.body));
    const zip = await JSZip.loadAsync(MINI);
    const p = "xl/worksheets/sheet1.xml";
    // FA10130 的「希腊胶袋非正配」VAR.1、S 码 7 件（BI14）
    const xml = (await zip.file(p).async("string")).replace('<c r="BR14">', '<c r="BI14"><v>7</v></c><c r="BR14">');
    zip.file(p, xml);
    const f = new FormData();
    f.append("file", new Blob([await zip.generateAsync({ type: "nodebuffer" })]), "x.xlsx");
    const pv = (await t.api("POST", "/api/import/preview", f, op)).body;
    assert.ok(pv.warnings.includes("包装管理里没有「希腊胶袋非正配PB」，导入时会自动加上"), pv.warnings.join("\n"));
    const cm = await t.api("POST", "/api/import/commit", { token: pv.token }, op);
    assert.equal(cm.status, 200, JSON.stringify(cm.body));
    const now = (await t.api("GET", "/api/packings", undefined, op)).body.packings;
    assert.deepEqual(now.map((x) => x.name), ["意大利胶袋正配AB", "意大利胶袋非正配PB", "希腊胶袋非正配PB", "意大利纸盒正配AS", "意大利纸盒非正配PS"]);
    const id = t.db.prepare("SELECT id FROM styles WHERE art_no = 'FA10130'").get().id;
    const got = (await t.api("GET", `/api/styles/${id}`, undefined, op)).body;
    assert.deepEqual(got.style.packings.find((x) => x.packingId === now[2].id).qty, { 1: { S: 7 } });
    assert.equal(pv.styles.find((x) => x.artNo === "FA10130").total, got.computed.cut.total);
  } finally {
    await t.stop();
  }
});

test("20 MB 的总表也不占多少内存（服务器只给 460 MB，以前这么大的一导就崩）", async () => {
  const cells = (r) => Array.from({ length: 26 }, (_, i) => `<c r="${String.fromCharCode(65 + i)}${r}" s="12"><f>IF($C$${r}=0,0,$C$${r})</f><v>0</v></c>`).join("");
  const rows = ['<row r="1"><c r="C1" t="str"><v>货号</v></c></row>', '<row r="2"><c r="C2" t="str"><v>FA1</v></c></row>'];
  for (let r = 3; r < 13000; r++) rows.push(`<row r="${r}">${cells(r)}</row>`);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "erp-import-")), "big.xlsx");
  try {
    fs.writeFileSync(file, await bookOf(rows));
    const code = `require(${JSON.stringify(require.resolve("../server/importers/workbook-reader"))}).readWorkbook(${JSON.stringify(file)}).then((b) => console.log(b.rows.size))`;
    assert.equal(execFileSync(process.execPath, ["--max-old-space-size=100", "-e", code], { encoding: "utf8" }).trim(), "1");
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test("总表表头写「6 换行 116cm」这种童装尺码、S/M：配比和数量照样导入；认不出的列填了数才提示", async () => {
  const book = await readWorkbook(MINI);
  const at = (t) => [...book.header].find(([, x]) => x.v === t)[0];
  const [xs, s, m, xxl] = ["XS", "S", "M", "XXL"].map(at);
  book.header.set(xs, { v: "3\n98cm", f: null });
  book.header.set(s, { v: "6\n116cm", f: null });
  book.header.set(xxl, { v: "无尺码", f: null }); // 没人填数
  const { styles, warnings } = parseMasterSheet(book);
  const was = parsed.styles[0], now = styles[0];
  assert.deepEqual(now.sizes.slice(0, 3), ["3", "6", "M"], "照表头的顺序");
  for (const c of was.colors) {
    const n = now.colors.find((x) => x.idx === c.idx);
    assert.deepEqual([n.ratio["3"], n.ratio["6"], n.ratio.M], [c.ratio.XS, c.ratio.S, c.ratio.M]);
  }
  assert.ok(!warnings.some((w) => /认不出的尺码/.test(w)), warnings.join());
  // 「3」和「3 换行 98cm」两列都有：合成一个码，哪列填了用哪列
  const two = await readWorkbook(MINI);
  two.header.set(xs, { v: "3", f: null });
  two.header.set(xxl, { v: "3\n98cm", f: null });
  assert.deepEqual(parseMasterSheet(two).styles[0].colors.map((c) => c.ratio["3"]), was.colors.map((c) => c.ratio.XS));
  book.header.set(m, { v: "合计件", f: null });
  assert.ok(parseMasterSheet(book).warnings.some((w) => /认不出的尺码（合计件）/.test(w)));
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
  // 下一个货号自己一行表头，尺码不一样（童码，还有标准码里没有的 6）
  fen.addRow(["系列", "货号", "款号", "款式", "面料", "品名", "中文颜色", "意大利颜色", "组色", "6", "小计", "订单数", "出运数", "工厂"]);
  fen.addRow(["童装", "T2", "M2", "款", "汗布", "配比", "", "ROSSO", "VAR1", 2, 2, 2, null, "甲厂"]);
  const mx = wb.addWorksheet("面辅料明细");
  mx.addRow(["货号", "大类", "类别", "部位", "组色", "品名", "颜色", "单位", "技术单耗", "毛幅宽", "克重", "损耗", "订货单耗", "确认单耗", "订单数", " 单价 ", "染费", "供应商", "合同号（备注栏）"]);
  mx.addRow(["T2", "面料", "汗布", "大身", "VAR1", "童装布", "红", "公斤", 0.2, 1.5, 0.2, 1, 0.06, 0.06, 3, 30, null, "布厂", "ML002"]);
  mx.addRow(["T1", "面料", "汗布", "大身", "VAR1", "40S汗布", "白", "公斤", 0.5, 1.5, 0.2, 1.05, 0.1575, 0.16, 21, 40, 5, "布厂", "ML001"]);
  mx.addRow(["T1", "绣印花", "印花", "", "VAR1", "胸前印花", "", "件", 1, 1, 1, 1, 1, 1, 21, 2, null, "印厂", ""]);
  mx.addRow(["T1", "包装辅料", "胶袋", "", "不分组色", "35*29", "透明", "个", 1, 1, 1, 1, 1, 1, 21, 0.9, null, "包装厂", ""]);
  mx.addRow(["T1", "包装辅料", "箱贴", "", "不分组色", "外箱贴", "", "套", 1, 1, 1, 1, 1, 1, 3, 0.1, null, "包装厂", ""]);
  mx.addRow(["T1", "包装辅料", "条形码", "", "不分组色", "胶袋条形码", "", "套", 2, 1, 1, 1, 2, 2, 21, 0.1, null, "包装厂", ""]);
  mx.addRow(["T1", "包装辅料", "条形码", "", "不分组色", "胶袋尺码贴", "", "个", 1, 1, 1, 1, 1, 1, 21, 0.1, null, "包装厂", ""]);
  mx.addRow(["T1P", "工费", "胶袋决算", "", "不分组色", "", "", "件", 1, 1, 1, 1, 1, 1, 21, 13, null, "", ""]);
  const book = await readWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.ok(book.lina, "认出是分数表 + 面辅料明细");
  const lina = linaToMaster(book.lina);
  const { styles, warnings } = parseMasterSheet(lina);
  assert.deepEqual([...lina.warnings, ...warnings], ["分数表里有认不出的尺码「小计」，这一列没导入"]);
  assert.equal(styles.length, 2);
  const [s, t2] = styles;
  assert.deepEqual([t2.artNo, t2.sizes, t2.colors[0].ratio], ["T2", ["6"], { 6: 2 }], "每个货号照自己那行表头认尺码");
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
  const bar = byName["胶袋条形码"];
  assert.deepEqual([bar.m.basis, bar.m.bySize, bar.line.orderMat], ["pack", true, 42], "胶袋条形码默认按分数、按码");
  assert.deepEqual([byName["胶袋尺码贴"].m.basis, byName["胶袋尺码贴"].m.bySize], ["bag", true], "胶袋尺码贴照旧");
  assert.equal(byName["胶袋决算"].m.kind, "labor");
  assert.equal(byName["胶袋决算"].m.lines[0].price, 13);
});

test("表里嵌的图（WPS 单元格图片）跟着导入：配色图做款式图，辅料图做物料图，压成 JPEG", async () => {
  const ExcelJS = require("exceljs");
  const sharp = require("sharp");
  const wb = new ExcelJS.Workbook();
  const fen = wb.addWorksheet("分数表");
  fen.addRow(["系列", "货号", "款号", "款式", "面料", "品名", "中文颜色", "意大利颜色", "组色", "42/S", "订单数", "出运数", "工厂"]);
  fen.addRow(["女装", "T1", "M1", "款", "汗布", "配比", "998#导入米", "PANNA", "VAR1", 1, 1]);
  fen.addRow(["女装", "T1", "M1", "款", "汗布", "配比", "998#导入米", "PANNA", "VAR2", 1, 1]);
  fen.addRow(["女装", "T1", "M1", "款", "汗布", "胶袋正AB", "", "", "VAR1", 10, 10]);
  fen.addRow(["女装", "T1", "M1", "款", "汗布", "订单总合计", "", "", "VAR1&2&3&4", 10, 10, 10]);
  const mx = wb.addWorksheet("面辅料明细");
  const img = (id) => `=DISPIMG("${id}",1)`;
  mx.addRow(["货号", "大类", "类别", "组色", "品名", "单位", "技术单耗", "订单数", "单价", "供应商", "辅料图1", "辅料图2", "配色图1", "配色图2", "辅料图3", "辅料图4"]);
  mx.addRow(["T1", "车缝辅料", "主标", "VAR1", "主标A", "个", 1, 10, 0.1, "标厂", img("ID_BACK"), img("ID_LABEL"), img("ID_COLOR"), null, img("ID_SAME")]);
  mx.addRow(["T1", "车缝辅料", "纽扣", "VAR1", "扣子", "个", 1, 10, 0.2, "扣厂", null, null, img("ID_COLOR"), img("ID_BAD")]);
  const many = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `ID_M${i}`); // 一条物料两个色组的行各贴 4 张不一样的：只留前 6 张
  for (const [v, ids] of [["VAR1", many.slice(0, 4)], ["VAR2", many.slice(4)]]) mx.addRow(["T1", "车缝辅料", "洗标", v, "洗标B", "个", 1, 10, 0.3, "标厂", img(ids[0]), img(ids[1]), null, null, img(ids[2]), img(ids[3])]);
  const zip = await JSZip.loadAsync(await wb.xlsx.writeBuffer());
  const png = await sharp({ create: { width: 2000, height: 1000, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
  const pics = [["ID_LABEL", "media/a.png"], ["ID_COLOR", "media/b.png"], ["ID_BAD", "media/c.png"], ["ID_BACK", "media/d.png"], ["ID_SAME", "media/a.png"], ...many.map((id, i) => [id, `media/m${i}.png`])];
  zip.file("xl/cellimages.xml", `<etc:cellImages xmlns:etc="x" xmlns:r="y">${pics.map(([id], i) =>
    `<etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i}" name="${id}"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i}"/></xdr:blipFill></xdr:pic></etc:cellImage>`).join("")}</etc:cellImages>`);
  zip.file("xl/_rels/cellimages.xml.rels", `<Relationships>${pics.map(([, p], i) => `<Relationship Id="rId${i}" Target="${p}"/>`).join("")}</Relationships>`);
  zip.file("xl/media/a.png", png);
  zip.file("xl/media/b.png", png);
  zip.file("xl/media/c.png", Buffer.from("not an image"));
  for (const i of many.keys()) zip.file(`xl/media/m${i}.png`, await sharp({ create: { width: 100 + i, height: 100, channels: 3, background: "#0000ff" } }).png().toBuffer());
  zip.file("xl/media/d.png", await sharp({ create: { width: 600, height: 900, channels: 3, background: "#00ff00" } }).png().toBuffer());

  const t = await startApp();
  try {
    const op = await t.login(OPERATOR);
    const form = new FormData();
    form.append("file", new Blob([await zip.generateAsync({ type: "nodebuffer" })]), "lina.xlsx");
    const pv = await t.api("POST", "/api/import/preview", form, op);
    assert.equal(pv.status, 200, JSON.stringify(pv.body));
    assert.ok(pv.body.warnings.some((w) => /1 张图片读不出来/.test(w)), JSON.stringify(pv.body.warnings));
    assert.ok(pv.body.warnings.includes("有 1 处的图超过 6 张，只导入了前 6 张"), JSON.stringify(pv.body.warnings));
    const cm = await t.api("POST", "/api/import/commit", { token: pv.body.token, contractNo: "PIC" }, op);
    assert.equal(cm.status, 200, JSON.stringify(cm.body));
    const [st] = (await t.api("GET", `/api/contracts/${cm.body.contractId}`, undefined, op)).body.styles;
    const got = (await t.api("GET", `/api/styles/${st.id}`, undefined, op)).body;
    assert.deepEqual([got.style.colors[0].name, got.style.colors[0].nameZh], ["PANNA", "998#导入米"], "色组存意大利颜色 + 中文颜色");
    assert.deepEqual((await t.api("GET", "/api/color-pairs", undefined, op)).body.rows[0], { zh: "998#导入米", it: "PANNA" }, "新的一对记进对照表");
    assert.equal(got.images.length, 1, "配色图去重后一张款式图，坏图跳过");
    assert.deepEqual([got.images[0].width, got.images[0].height], [1600, 800]);
    const label = got.style.materials.find((m) => m.name === "主标A");
    const button = got.style.materials.find((m) => m.name === "扣子");
    const wash = got.style.materials.find((m) => m.name === "洗标B");
    assert.deepEqual(got.materialImages[wash.id].map((p) => p.width), [100, 101, 102, 103, 104, 105]);
    assert.deepEqual(Object.keys(got.materialImages).sort(), [label.id, wash.id].sort(), "没有辅料图的扣子不带图");
    assert.deepEqual(got.materialImages[label.id].map((p) => [p.width, p.height]), [[533, 800], [800, 400]], "辅料图1–4 都要，照先后排；一样的图只留一张");
    const jpg = (await t.api("GET", `/api/images/${got.materialImages[label.id][0].id}`, undefined, op)).body;
    assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff], "存成 JPEG");
    assert.ok(button);

    // 复制货号：物料图跟着换成新物料的 id
    const cp = await t.api("POST", `/api/styles/${st.id}/copy`, undefined, op);
    assert.equal(cp.status, 200, JSON.stringify(cp.body));
    const copied = (await t.api("GET", `/api/styles/${cp.body.style.id}`, undefined, op)).body;
    const newLabel = copied.style.materials.find((m) => m.name === "主标A");
    assert.notEqual(newLabel.id, label.id);
    assert.deepEqual(copied.materialImages[newLabel.id].map((p) => p.width), [533, 800]);
    assert.equal(copied.images.length, 1);

    // 删掉带图的物料再保存、又撤回来（或冲突后用自己的）：图还在；真不要了的，下次起服务时清
    const doc = { ...got.style, materials: got.style.materials.filter((m) => m.id !== label.id) };
    const sv = await t.api("PUT", `/api/styles/${st.id}`, { doc, version: got.style.version }, op);
    assert.equal(sv.status, 200, JSON.stringify(sv.body));
    const back = await t.api("PUT", `/api/styles/${st.id}`, { doc: got.style, version: sv.body.style.version }, op);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual((await t.api("GET", `/api/styles/${st.id}`, undefined, op)).body.materialImages, got.materialImages);
    t.db.prepare("DELETE FROM materials WHERE id = ?").run(label.id);
    require("../server/repositories").createRepositories(t.db).images.pruneMaterialImages();
    assert.equal(t.db.prepare("SELECT count(*) n FROM style_images WHERE material_id = ?").get(label.id).n, 0);
  } finally {
    await t.stop();
  }
});

test("整个订单导出再导回来：每个货号的业务员照自己那张面料表；一样的货号、色组太多的说清楚", async () => {
  const t = await startApp();
  try {
    const op = await t.login(OPERATOR), { packings } = (await t.api("GET", "/api/packings", undefined, op)).body;
    const user = { id: t.db.prepare("SELECT id FROM users LIMIT 1").get().id, name: "" };
    const c = (await t.api("POST", "/api/contracts", { contractNo: "SPS" }, op)).body.contract;
    const add = (artNo, salesperson, edit = (d) => d) => {
      const doc = edit(FIXTURES[0].build());
      return t.services.styles.createFromDoc(c.id, { ...doc, artNo, salesperson, packings: doc.packings.map((p, i) => ({ ...p, packingId: packings[i].id })) }, user);
    };
    const six = (d) => ({ ...d, colors: [1, 2, 3, 4, 5].map((idx) => ({ idx, name: `C${idx}`, ratio: { XS: 1, S: 1 } })), materials: [] });
    const styleIds = [add("SP1", "王芳"), add("SP2", "李娜")], five = add("SP5", "李娜", six);
    const file = async (q) => (await t.services.export.file("contract", { id: c.id, ...q }, user)).buffer;
    const pv = await t.services.importer.preview(await file({ styles: styleIds.join(",") }), user);
    assert.equal(pv.salesperson, "王芳、李娜");
    const done = t.services.importer.commit(pv.token, { contractNo: "SPS2" }, user);
    const sps = t.db.prepare("SELECT art_no, salesperson FROM styles WHERE contract_id = ? ORDER BY art_no").all(done.contractId);
    assert.deepEqual(sps.map((s) => [s.art_no, s.salesperson]), [["SP1", "王芳"], ["SP2", "李娜"]]);
    await assert.rejects(async () => t.services.importer.preview(await file({ styles: five }), user), /SP5：色组超过 4 个/);

    // 第二个货号改成跟第一个一样
    const wb = new (require("exceljs").Workbook)();
    await wb.xlsx.load(MINI);
    const ws = wb.getWorksheet("物料明细总表");
    ws.eachRow((row) => { if (row.getCell(3).value === "FA10131") row.getCell(3).value = "FA10130"; });
    const dup = await t.services.importer.preview(Buffer.from(await wb.xlsx.writeBuffer()), user);
    assert.ok(dup.warnings.includes("FA10130：表里有两个一样的货号，只导入第一个"), dup.warnings.join("\n"));
  } finally { await t.stop(); }
});
