"use strict";
// 数据库升级到 v4：各订单的分数合成一套（包装管理）、领料搬成第一批、货号版本号 +1；v6：每码规格拆出单位、库存修正表；v12：入库搬成分批。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.NODE_ENV = "test";
const { openDb } = require("../server/db/connection");
const { migrate, MIGRATIONS, splitSpecUnit } = require("../server/db/schema");
const { loadConfig } = require("../server/config");
const { createApp } = require("../server/app");

/** 在 dir 里建一个 v3 的库：两个订单各自一套分数（有重复的），老的单个领料数 */
function buildV3(dir) {
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 3)) db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 3");
    db.exec(`
      INSERT INTO contracts (id, contract_no, created_at, updated_at) VALUES ('A', 'FW2627', 1, 1), ('B', 'SS2728', 2, 2);
      INSERT INTO packings (id, contract_id, seq, name, code, pack, mode) VALUES
        ('pa1', 'A', 1, '意大利胶袋正配AB', 'AB', 'bag', 'ratio'),
        ('pa2', 'A', 2, '希腊胶袋非正配PB', 'PB', 'bag', 'free'),
        ('pa3', 'A', 3, '希腊胶袋非正配PB', 'PB', 'bag', 'free'),
        ('pb1', 'B', 1, '意大利胶袋正配AB', 'AB', 'bag', 'ratio'),
        ('pb2', 'B', 2, '西班牙纸盒非正配PS', 'PS', 'box', 'free'),
        ('pb3', 'B', 3, '希腊胶袋非正配PB', 'PB', 'bag', 'free');
      INSERT INTO styles (id, contract_id, seq, art_no, sizes, version, created_at, updated_at) VALUES
        ('sA', 'A', 1, 'FA1', '[]', 3, 1, 1), ('sB', 'B', 1, 'FB1', '["M"]', 1, 2, 2);
      INSERT INTO style_colors (style_id, idx, name, ratio) VALUES ('sB', 1, '白', '{"M":1}');
      INSERT INTO style_packings (style_id, packing_id, target, qty) VALUES
        ('sA', 'pa1', 100, '{}'), ('sA', 'pa3', 0, '{"1":{"S":5}}'),
        ('sB', 'pb1', 200, '{}'), ('sB', 'pb3', 0, '{"1":{"M":7}}');
      INSERT INTO materials (id, style_id, seq, kind, basis) VALUES ('m1', 'sA', 1, 'fabric', 'color');
      INSERT INTO material_lines (material_id, color_idx, bolts, picked, extra_fee) VALUES ('m1', 1, 29, 529.5, NULL), ('m1', 2, NULL, NULL, NULL);
      INSERT INTO oplog (contract_id, user_id, action, created_at) VALUES
        ('A', 'u1', '保存', 1), ('A', 'u2', '导出订单', 2), ('B', 'u3', '新建订单', 3);
    `);
  } finally {
    db.close();
  }
}

test("v3 → v4：一样的分数合成一种（同一订单里两种一样的不合）；货号填的数量跟着走；领料搬成第一批", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-mig-"));
  buildV3(dir);
  const db = openDb(path.join(dir, "erp.db"));
  try {
    migrate(db);

    assert.equal(db.prepare("PRAGMA user_version").get().user_version, MIGRATIONS.length);
    const pk = db.prepare("SELECT id, name FROM packings ORDER BY seq").all().map((p) => `${p.id}:${p.name}`);
    assert.deepEqual(pk, ["pa1:意大利胶袋正配AB", "pa2:希腊胶袋非正配PB", "pa3:希腊胶袋非正配PB", "pb2:西班牙纸盒非正配PS"]);
    assert.ok(!db.prepare("PRAGMA table_info(packings)").all().some((c) => c.name === "contract_id"));
    const sp = db.prepare("SELECT style_id, packing_id, target, qty FROM style_packings ORDER BY style_id, packing_id").all()
      .map((r) => `${r.style_id}/${r.packing_id}/${r.target}/${r.qty}`);
    assert.deepEqual(sp, ["sA/pa1/100/{}", 'sA/pa3/0/{"1":{"S":5}}', "sB/pa1/200/{}", 'sB/pa2/0/{"1":{"M":7}}']);
    // v4 合并分数时动到的货号 +1；v6、v7（四舍五入开关、追加订单、出入库）又各给所有货号 +1（v11 也是），开着的老页面保存时提示刷新
    assert.deepEqual(db.prepare("SELECT version FROM styles ORDER BY id").all().map((r) => r.version), [6, 4]);
    assert.deepEqual(db.prepare("SELECT updated_by FROM contracts ORDER BY id").all().map((r) => r.updated_by), ["u1", "u3"], "最后修改人取操作记录，导出不算");
    const batches = db.prepare("SELECT batches FROM material_lines ORDER BY color_idx").all().map((r) => JSON.parse(r.batches));
    assert.deepEqual(batches, [[{ date: "", bolts: 29, picked: 529.5, extraFee: null }], []]);
    // 改名后的表外键要指向新的 packings：删一种分数，货号里填的数量跟着删
    assert.deepEqual(db.prepare("PRAGMA foreign_key_list(style_packings)").all().map((f) => f.table).sort(), ["packings", "styles"]);
    db.prepare("DELETE FROM packings WHERE id = 'pa2'").run();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM style_packings WHERE packing_id = 'pa2'").get().n, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v4 之后，部署前开着的页面或本机备份用老分数 id 保存：换成合并后的 id，数量不丢", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-mig-"));
  buildV3(dir);
  const ctx = createApp(loadConfig({ dataDir: dir }));
  try {
    assert.deepEqual(ctx.db.prepare("SELECT old_id, new_id FROM packing_alias ORDER BY old_id").all().map((r) => `${r.old_id}>${r.new_id}`),
      ["pb1>pa1", "pb3>pa2"]);
    const { style } = ctx.services.styles.get("sB");
    const oldId = { pa1: "pb1", pa2: "pb3" }; // 订单 B 自己原来的分数 id
    style.packings = style.packings.map((p) => ({ ...p, packingId: oldId[p.packingId] || p.packingId }));
    ctx.services.styles.save("sB", { doc: style, version: style.version }, { id: "u1", name: "甲" });
    const sp = ctx.db.prepare("SELECT packing_id, target, qty FROM style_packings WHERE style_id = 'sB' ORDER BY packing_id").all()
      .map((r) => `${r.packing_id}/${r.target}/${r.qty}`);
    assert.deepEqual(sp, ["pa1/200/{}", 'pa2/0/{"1":{"M":7}}']);
  } finally {
    ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v5 → v6：每码规格「30cm」能拆的拆成数字 + 单位（每个码单位都一样才拆）；建好库存修正表", () => {
  assert.deepEqual(splitSpecUnit({ XS: "30cm", S: "32cm", M: "34.5 cm" }), { specs: { XS: "30", S: "32", M: "34.5" }, unit: "cm" });
  assert.deepEqual(splitSpecUnit({ XS: "30厘米" }), { specs: { XS: "30" }, unit: "厘米" });
  assert.equal(splitSpecUnit({ XS: "30cm", S: "32mm" }), null, "单位不一样不拆");
  assert.equal(splitSpecUnit({ XS: "30", S: "32" }), null, "没写单位的不动");
  assert.equal(splitSpecUnit({ XS: "XL码" }), null, "不是数字开头的不动");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-mig-"));
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 5)) db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 5");
    db.exec(`
      INSERT INTO contracts (id, contract_no, created_at, updated_at) VALUES ('A', 'FW2627', 1, 1);
      INSERT INTO styles (id, contract_id, seq, art_no, sizes, version, created_at, updated_at) VALUES ('sA', 'A', 1, 'FA1', '[]', 1, 1, 1);
      INSERT INTO materials (id, style_id, seq, kind, basis, by_size, size_specs) VALUES
        ('m1', 'sA', 1, 'sewing', 'color', 1, '{"XS":"50cm","S":"52 cm"}'),
        ('m2', 'sA', 2, 'sewing', 'color', 1, '{"XS":"50cm","S":"2寸"}'),
        ('m3', 'sA', 3, 'sewing', 'color', 0, '{}');
    `);
    migrate(db);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, MIGRATIONS.length);
    const rows = db.prepare("SELECT id, size_specs, size_spec_unit FROM materials ORDER BY id").all()
      .map((r) => `${r.id}|${r.size_specs}|${r.size_spec_unit}`);
    assert.deepEqual(rows, ['m1|{"XS":"50","S":"52"}|cm', 'm2|{"XS":"50cm","S":"2寸"}|', "m3|{}|"]);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stock_fixes'").get(), "库存修正表");
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v10 → v11：物料的使用部位抄到每一行；货号的业务员取订单的；开着的老页面版本号 +1", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-mig-"));
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 10)) db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 10");
    db.exec(`
      INSERT INTO contracts (id, contract_no, salesperson, created_at, updated_at) VALUES ('A', 'FW2627', '小王', 1, 1);
      INSERT INTO styles (id, contract_id, seq, art_no, version, created_at, updated_at) VALUES ('sA', 'A', 1, 'FA1', 3, 1, 1);
      INSERT INTO materials (id, style_id, seq, kind, part, basis) VALUES ('m1', 'sA', 1, 'fabric', '大身', 'color'), ('m2', 'sA', 2, 'sewing', '领口', 'all');
      INSERT INTO material_lines (material_id, color_idx) VALUES ('m1', 1), ('m1', 2), ('m2', NULL);
    `);
    migrate(db);
    assert.deepEqual(db.prepare("SELECT part FROM material_lines ORDER BY material_id, color_idx").all().map((r) => r.part), ["大身", "大身", "领口"]);
    assert.deepEqual(db.prepare("SELECT salesperson, composition_real, version FROM styles").all().map((r) => ({ ...r })), [{ salesperson: "小王", composition_real: "", version: 4 }]);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v11 → v12：老的入库（入库日期 + 实收）搬成第一批，入库单号不动；没入过库的是空的；季节多一列上一季件数", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-mig-"));
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 11)) db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 11");
    const rows = [{ kind: "fabric", name: "CVC棉毛", color: "白", unit: "公斤", price: 38, qty: 120.5, checked: true }];
    db.prepare(`INSERT INTO contracts (id, contract_no, created_at, updated_at) VALUES ('A', 'FW2627', 1, 1)`).run();
    db.prepare(`INSERT INTO purchase_orders (id, contract_id, po_no, created_at, updated_at, received_on, received, receipt_no) VALUES
      ('p1', 'A', 'ML001', 1, 1, '2026-11-02', ?, 'FW2627ML0001'), ('p2', 'A', 'ML002', 2, 2, '', '[]', '')`).run(JSON.stringify(rows));
    migrate(db);
    const got = db.prepare("SELECT id, receipts, receipt_no FROM purchase_orders ORDER BY id").all().map((r) => [r.id, JSON.parse(r.receipts), r.receipt_no]);
    assert.deepEqual(got, [["p1", [{ date: "2026-11-02", rows }], "入FW2627ML001"], ["p2", [], ""]], "后来单号改成 入 + 季节 + 合同号");
    assert.equal(db.prepare("SELECT prev_total FROM contracts").get().prev_total, null);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v13：出库各批里的附加费用加起来搬到物料行（单价后面的附加费用），批次里清掉；没分批的老数据照搬；货号版本号 +1", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-v13-"));
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 12)) db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 12");
    const bs = JSON.stringify([{ date: "", picked: 10, extraFee: 20 }, { date: "", picked: 5, extraFee: 5.5 }, { date: "", picked: 1, extraFee: null }]);
    db.exec(`
      INSERT INTO contracts (id, contract_no, created_at, updated_at) VALUES ('A', 'FW2728', 1, 1);
      INSERT INTO styles (id, contract_id, seq, art_no, sizes, version, created_at, updated_at) VALUES ('s1', 'A', 1, 'FA1', '[]', 3, 1, 1);
      INSERT INTO materials (id, style_id, seq, kind, basis) VALUES ('m1', 's1', 1, 'fabric', 'color');
      INSERT INTO material_lines (material_id, color_idx, extra_fee, batches) VALUES ('m1', 1, 25.5, '${bs}'), ('m1', 2, -3, '[]'), ('m1', 3, NULL, '[]');
    `);
    migrate(db);
    const rows = db.prepare("SELECT color_idx, fee, fee_note, extra_fee, batches FROM material_lines ORDER BY color_idx").all();
    assert.deepEqual(rows.map((r) => r.fee), [25.5, -3, null]);
    assert.deepEqual(JSON.parse(rows[0].batches).map((b) => b.extraFee), [null, null, null]);
    assert.ok(rows.every((r) => r.extra_fee === null && r.fee_note === ""));
    assert.equal(db.prepare("SELECT version FROM styles WHERE id = 's1'").get().version, 4);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v21：已经录好的条形码、尺码贴改成按尺码订货，别的物料不动；货号版本号 +1", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-v21-"));
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 20)) step.noFk || db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 20");
    db.exec(`
      INSERT INTO contracts (id, contract_no, created_at, updated_at) VALUES ('A', 'FW2728', 1, 1);
      INSERT INTO styles (id, contract_id, seq, art_no, sizes, version, created_at, updated_at) VALUES ('s1', 'A', 1, 'FA1', '[]', 3, 1, 1), ('s2', 'A', 2, 'FA2', '[]', 3, 1, 1);
      INSERT INTO materials (id, style_id, seq, kind, basis, label) VALUES ('m1', 's1', 1, 'packing', 'bag', '条形码'), ('m2', 's1', 2, 'packing', 'bag', '尺码贴'), ('m3', 's2', 1, 'packing', 'all', '箱贴');
    `);
    migrate(db);
    assert.deepEqual(db.prepare("SELECT by_size FROM materials ORDER BY id").all().map((r) => r.by_size), [1, 1, 0]);
    assert.deepEqual(db.prepare("SELECT version FROM styles ORDER BY id").all().map((r) => r.version), [4, 3]);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v23：工费的数量依据认成「全部订单」的，照决算标记改回胶袋 / 纸盒；两个都标的、别的物料不动；货号版本号 +1", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-v23-"));
  const db = openDb(path.join(dir, "erp.db"));
  try {
    for (const step of MIGRATIONS.slice(0, 22)) step.noFk || db.tx(() => (typeof step === "function" ? step(db) : db.exec(step)));
    db.exec("PRAGMA user_version = 22");
    db.exec(`
      INSERT INTO contracts (id, contract_no, created_at, updated_at) VALUES ('A', 'SS2027', 1, 1);
      INSERT INTO styles (id, contract_id, seq, art_no, sizes, version, created_at, updated_at) VALUES ('s1', 'A', 1, 'FA1', '[]', 3, 1, 1), ('s2', 'A', 2, 'FA2', '[]', 3, 1, 1);
      INSERT INTO materials (id, style_id, seq, kind, basis, in_bag_cost, in_box_cost) VALUES ('m1', 's1', 1, 'labor', 'all', 1, 0), ('m2', 's1', 2, 'labor', 'all', 0, 1),
        ('m3', 's2', 1, 'labor', 'all', 1, 1), ('m4', 's2', 2, 'packing', 'all', 1, 0);
    `);
    migrate(db);
    assert.deepEqual(db.prepare("SELECT basis FROM materials ORDER BY id").all().map((r) => r.basis), ["bag", "box", "all", "all"]);
    assert.deepEqual(db.prepare("SELECT version FROM styles ORDER BY id").all().map((r) => r.version), [4, 3]);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
