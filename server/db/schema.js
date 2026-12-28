"use strict";
// 建表与迁移。版本号存在 PRAGMA user_version，启动时从当前版本往后依次执行。
// 时间一律存毫秒时间戳；金额、单耗存 REAL，跟 Excel 同样的浮点算法，结果才能逐格对上。
const { uid } = require("../utils/ids");
const { DEFAULT_QUALITY, DEFAULT_PRINT_NOTE, DEFAULT_TEST_NOTE } = require("../domain/po-terms");
const { DEFAULT_PACKINGS } = require("../domain/default-packings");
const { slipNo } = require("../domain/slip-no");

const MIGRATIONS = [
  // v1：初始表结构（设计文档第 5 节）
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'operator')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE contracts (
    id TEXT PRIMARY KEY,
    contract_no TEXT NOT NULL UNIQUE,
    customer TEXT NOT NULL DEFAULT '',
    salesperson TEXT NOT NULL DEFAULT '',
    remark TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- 分数方案：ratio=正配（填目标件数，按配比装箱），free=非正配（按色按码手填）
  CREATE TABLE packings (
    id TEXT PRIMARY KEY,
    contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    pack TEXT NOT NULL CHECK (pack IN ('bag', 'box')),
    mode TEXT NOT NULL CHECK (mode IN ('ratio', 'free'))
  );
  CREATE INDEX idx_packings_contract ON packings(contract_id, seq);

  -- 货号。version 每次保存 +1，用来发现"别人刚改过"，免得两个人互相覆盖
  CREATE TABLE styles (
    id TEXT PRIMARY KEY,
    contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    art_no TEXT NOT NULL,
    model_no TEXT NOT NULL DEFAULT '',
    model_name TEXT NOT NULL DEFAULT '',
    fabric_desc TEXT NOT NULL DEFAULT '',
    factory TEXT NOT NULL DEFAULT '',
    pattern_maker TEXT NOT NULL DEFAULT '',
    composition TEXT NOT NULL DEFAULT '',
    sizes TEXT NOT NULL DEFAULT '[]',
    version INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    updated_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (contract_id, art_no)
  );
  CREATE INDEX idx_styles_contract ON styles(contract_id, seq);
  CREATE INDEX idx_styles_updated ON styles(updated_at);

  -- 色组：ratio 是 {尺码: 件数} 的正配配比
  CREATE TABLE style_colors (
    style_id TEXT NOT NULL REFERENCES styles(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    ratio TEXT NOT NULL DEFAULT '{}',
    extra_cut INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (style_id, idx)
  );

  -- 每个货号在每种分数下的数量：正配用 target，非正配用 qty {色组: {尺码: 件数}}
  CREATE TABLE style_packings (
    style_id TEXT NOT NULL REFERENCES styles(id) ON DELETE CASCADE,
    packing_id TEXT NOT NULL REFERENCES packings(id) ON DELETE CASCADE,
    target INTEGER NOT NULL DEFAULT 0,
    qty TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (style_id, packing_id)
  );

  -- 物料：共用信息；每个色组不同的（颜色、单价、领料…）在 material_lines
  CREATE TABLE materials (
    id TEXT PRIMARY KEY,
    style_id TEXT NOT NULL REFERENCES styles(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('fabric', 'sewing', 'packing', 'print', 'labor')),
    purchase_no TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    part TEXT NOT NULL DEFAULT '',
    supplier TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT '',
    width REAL,
    gsm REAL,
    net_use REAL,
    loss_rate REAL NOT NULL DEFAULT 0,
    confirm_use REAL,
    basis TEXT NOT NULL CHECK (basis IN ('color', 'all', 'bag', 'box')),
    in_bag_cost INTEGER NOT NULL DEFAULT 0,
    in_box_cost INTEGER NOT NULL DEFAULT 0,
    by_size INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_materials_style ON materials(style_id, seq);

  CREATE TABLE material_lines (
    material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    color_idx INTEGER,
    color TEXT NOT NULL DEFAULT '',
    shade TEXT NOT NULL DEFAULT '',
    price REAL,
    bolts REAL,
    picked REAL,
    extra_fee REAL
  );
  CREATE INDEX idx_material_lines ON material_lines(material_id);

  CREATE TABLE oplog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id TEXT,
    style_id TEXT,
    user_id TEXT,
    user_name TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_oplog_style ON oplog(style_id, id);
  `,

  // v2：设置（码型尺码）、采购合同、分数只存用到的
  (db) => {
    db.exec(`
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- 采购合同挂在销售合同下；物料行用 material_lines.po_id 归到某张采购合同（多个货号的物料可以进同一张）
    CREATE TABLE purchase_orders (
      id TEXT PRIMARY KEY,
      contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      po_no TEXT NOT NULL,
      supplier TEXT NOT NULL DEFAULT '',
      contact TEXT NOT NULL DEFAULT '',
      delivery TEXT NOT NULL DEFAULT '',
      owner TEXT NOT NULL DEFAULT '',
      order_date TEXT NOT NULL DEFAULT '',
      quality TEXT NOT NULL DEFAULT '',
      print_note TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (contract_id, po_no)
    );
    ALTER TABLE material_lines ADD COLUMN po_id TEXT REFERENCES purchase_orders(id) ON DELETE SET NULL;
    CREATE INDEX idx_material_lines_po ON material_lines(po_id);

    -- 以前每种分数都存一行，没填数的就是没用到
    DELETE FROM style_packings WHERE target = 0 AND qty = '{}';

    -- 部署前就开着的货号页（旧代码）保存时会被提示「别人刚改过」，不会把下面搬好的采购合同盖掉
    UPDATE styles SET version = version + 1;
    `);
    // 物料上手填的采购合同号搬成采购合同（同一销售合同里同号的合成一张）
    const rows = db.prepare(`SELECT s.contract_id, m.id, m.purchase_no, m.supplier FROM materials m
                             JOIN styles s ON s.id = m.style_id WHERE m.purchase_no <> '' AND m.kind <> 'labor'
                             ORDER BY s.created_at, m.seq`).all();
    const made = new Map();
    const now = Date.now();
    for (const r of rows) {
      const key = `${r.contract_id}\n${r.purchase_no}`;
      if (!made.has(key)) {
        made.set(key, uid());
        db.prepare(`INSERT INTO purchase_orders (id, contract_id, po_no, supplier, quality, print_note, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(made.get(key), r.contract_id, r.purchase_no, r.supplier, DEFAULT_QUALITY, DEFAULT_PRINT_NOTE, now, now);
      }
      db.prepare("UPDATE material_lines SET po_id = ? WHERE material_id = ?").run(made.get(key), r.id);
    }
    db.exec("UPDATE materials SET purchase_no = ''");
  },

  // v3：采购合同的检测指标也能改（以前固定写在代码里）
  (db) => {
    db.exec("ALTER TABLE purchase_orders ADD COLUMN test_note TEXT NOT NULL DEFAULT ''");
    db.prepare("UPDATE purchase_orders SET test_note = ?").run(DEFAULT_TEST_NOTE);
  },

  // v4：订单记最后修改人；领料分批次；按尺码订的物料每个尺码一个规格（拉链长度）；款式图；
  //     分数方案（包装管理）改成所有订单共用一套
  (db) => {
    db.exec(`
    ALTER TABLE contracts ADD COLUMN updated_by TEXT;
    ALTER TABLE materials ADD COLUMN size_specs TEXT NOT NULL DEFAULT '{}';
    -- [{ date, bolts, picked, extraFee }]；老的 bolts/picked/extra_fee 几列照样写合计，回退到旧版本时还看得到
    ALTER TABLE material_lines ADD COLUMN batches TEXT NOT NULL DEFAULT '[]';

    -- 图片存库里（随货号级联删除，备份库就带上了图）；导出 Excel 要按原比例摆，存下宽高
    CREATE TABLE style_images (
      id TEXT PRIMARY KEY,
      style_id TEXT NOT NULL REFERENCES styles(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      data BLOB NOT NULL,
      created_by TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_style_images ON style_images(style_id, seq);

    CREATE TABLE packings_new (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      name TEXT NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      pack TEXT NOT NULL CHECK (pack IN ('bag', 'box')),
      mode TEXT NOT NULL CHECK (mode IN ('ratio', 'free'))
    );
    CREATE TABLE style_packings_new (
      style_id TEXT NOT NULL REFERENCES styles(id) ON DELETE CASCADE,
      packing_id TEXT NOT NULL REFERENCES packings_new(id) ON DELETE CASCADE,
      target INTEGER NOT NULL DEFAULT 0,
      qty TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (style_id, packing_id)
    );
    -- 合并掉的老分数 id → 留下的那个：部署前开着的页面、本机备份里还是老 id，保存时换过来，不然那些分数的数量会被当成没用到删掉
    CREATE TABLE packing_alias (old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL);

    -- 部署前就开着的货号页（旧代码）保存时会被提示「别人刚改过」
    UPDATE styles SET version = version + 1;
    `);

    // 老订单的最后修改人：取操作记录里最近一条改动（导出不算改动）
    db.exec(`UPDATE contracts SET updated_by = (SELECT o.user_id FROM oplog o
               WHERE o.contract_id = contracts.id AND o.action NOT LIKE '导出%' ORDER BY o.id DESC LIMIT 1)`);

    // 以前一行一个领料数：搬成第一批
    const upd = db.prepare("UPDATE material_lines SET batches = ? WHERE rowid = ?");
    for (const r of db.prepare(`SELECT rowid AS id, bolts, picked, extra_fee FROM material_lines
                                WHERE bolts IS NOT NULL OR picked IS NOT NULL OR extra_fee IS NOT NULL`).all()) {
      upd.run(JSON.stringify([{ date: "", bolts: r.bolts, picked: r.picked, extraFee: r.extra_fee }]), r.id);
    }

    // 各订单的分数合成一套：名称、代码、胶袋/纸盒、正配/非正配都一样的算同一种。
    // 同一个订单里有两种一模一样的（少见）不合，不然那个订单的数量会撞在一起丢掉
    const insP = db.prepare("INSERT INTO packings_new (id, seq, name, code, pack, mode) VALUES (?, ?, ?, ?, ?, ?)");
    const groups = new Map();
    const newIdOf = new Map();
    let seq = 0;
    const old = db.prepare(`SELECT p.* FROM packings p LEFT JOIN contracts c ON c.id = p.contract_id
                            ORDER BY COALESCE(c.created_at, 0), p.contract_id, p.seq`).all();
    for (const p of old) {
      const key = JSON.stringify([p.name, p.code, p.pack, p.mode]);
      if (!groups.has(key)) groups.set(key, []);
      let hit = groups.get(key).find((g) => !g.contracts.has(p.contract_id));
      if (!hit) {
        hit = { id: p.id, contracts: new Set() };
        groups.get(key).push(hit);
        insP.run(p.id, ++seq, p.name, p.code, p.pack, p.mode);
      }
      hit.contracts.add(p.contract_id);
      newIdOf.set(p.id, hit.id);
    }
    const insSp = db.prepare("INSERT INTO style_packings_new (style_id, packing_id, target, qty) VALUES (?, ?, ?, ?)");
    for (const sp of db.prepare("SELECT * FROM style_packings").all()) insSp.run(sp.style_id, newIdOf.get(sp.packing_id), sp.target, sp.qty);
    if (!old.length) DEFAULT_PACKINGS.forEach((p, i) => insP.run(uid(), i + 1, p.name, p.code, p.pack, p.mode));
    const insA = db.prepare("INSERT INTO packing_alias (old_id, new_id) VALUES (?, ?)");
    for (const [from, to] of newIdOf) if (from !== to) insA.run(from, to);

    db.exec(`
    DROP TABLE style_packings;
    DROP TABLE packings;
    ALTER TABLE packings_new RENAME TO packings;
    ALTER TABLE style_packings_new RENAME TO style_packings;
    `);
    if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("v4 迁移后外键对不上");
  },

  // v5：款式图另存一张小图（列表头像、看图底部的缩略条用）；之前传的没有小图，就用原图
  `ALTER TABLE style_images ADD COLUMN thumb BLOB;`,

  // v6：按尺码订货的规格单位单独存（以前跟数字写在一起，如 30cm，能拆的拆开）；库存管理的手动修正
  (db) => {
    db.exec(`
    ALTER TABLE materials ADD COLUMN size_spec_unit TEXT NOT NULL DEFAULT '';
    -- item_key：[类别, 名称, 颜色, 单位]（JSON）；每次修正记改前改后，结余 = 各货号余欠合计 + 历次（改后 − 改前）
    CREATE TABLE stock_fixes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_key TEXT NOT NULL,
      qty_before REAL NOT NULL,
      qty_after REAL NOT NULL,
      created_by TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_stock_fixes_key ON stock_fixes(item_key);
    `);
    const upd = db.prepare("UPDATE materials SET size_specs = ?, size_spec_unit = ? WHERE id = ?");
    for (const r of db.prepare("SELECT id, size_specs FROM materials WHERE size_specs <> '{}'").all()) {
      const split = splitSpecUnit(JSON.parse(r.size_specs));
      if (split) upd.run(JSON.stringify(split.specs), split.unit, r.id);
    }
  },

  // v7：物料「四舍五入」开关；采购订单追加（ML001A…）和锁住的数量；采购入库（一张采购订单入一次库）
  `
  -- NULL = 没动过开关，按单位定（公斤、米这类留两位小数，其余取整）；1 取整；0 留两位小数
  ALTER TABLE materials ADD COLUMN round_qty INTEGER;
  -- 追加订单挂在原单（链头）下面，物料行的 po_id 一律指链头；只有最后一张数量实时算，前面的追加时锁住
  ALTER TABLE purchase_orders ADD COLUMN base_id TEXT;
  -- 锁住时的明细（跟导出的物料行一样的结构，JSON 数组）；NULL = 实时算
  ALTER TABLE purchase_orders ADD COLUMN frozen TEXT;
  -- 入库日期、实收：[{ kind, name, color, unit, price, qty }]（同名同色一行；单价存的是入库时的，物料行不在了还能算库存金额）
  ALTER TABLE purchase_orders ADD COLUMN received_on TEXT NOT NULL DEFAULT '';
  ALTER TABLE purchase_orders ADD COLUMN received TEXT NOT NULL DEFAULT '[]';
  CREATE INDEX idx_purchase_orders_base ON purchase_orders(base_id);
  -- 部署前就开着的货号页（旧代码）保存时会被提示「别人刚改过」，不会把出库来源这类新字段盖掉
  UPDATE styles SET version = version + 1;
  `,

  // v8：入库单号、出库单号（季节 + 合同号字头 + 4 位流水，入库出库各排各的）；以前入过库的按入库日期补上入库单号。
  // 出库单号 out_nos = { 出库工厂: 号 }（一张入库单发到一个工厂是一张出库单），第一次列出来时排
  (db) => {
    db.exec(`ALTER TABLE purchase_orders ADD COLUMN receipt_no TEXT NOT NULL DEFAULT '';
             ALTER TABLE purchase_orders ADD COLUMN out_nos TEXT NOT NULL DEFAULT '{}';`);
    const rows = db.prepare(`SELECT p.id, p.po_no, p.contract_id, c.contract_no FROM purchase_orders p JOIN contracts c ON c.id = p.contract_id
                             WHERE p.received_on <> '' ORDER BY p.received_on, p.created_at, p.rowid`).all();
    const taken = new Map();
    for (const r of rows) {
      if (!taken.has(r.contract_id)) taken.set(r.contract_id, []);
      const no = slipNo("入", r.contract_no, r.po_no); // 后面一步反正统一改成 入 + 季节 + 合同号
      taken.get(r.contract_id).push(no);
      db.prepare("UPDATE purchase_orders SET receipt_no = ? WHERE id = ?").run(no, r.id);
    }
  },
  // v9：颜色与数量里每种分数每色每码的入库数、出运数（成衣件数；只存改过的格子，没改的照上一行带入）
  `
  ALTER TABLE style_packings ADD COLUMN in_qty TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE style_packings ADD COLUMN ship_qty TEXT NOT NULL DEFAULT '{}';
  `,
  // v10：面料分素色、印花（印花的颜色只在本季节用，不进颜色词库）；名称里带「印花」的老面料算印花
  `
  ALTER TABLE materials ADD COLUMN print INTEGER NOT NULL DEFAULT 0;
  UPDATE materials SET print = 1 WHERE kind = 'fabric' AND name LIKE '%印花%';
  -- 部署前就开着的这些货号页（旧代码不带 print）保存时会被提示「别人刚改过」，不会把印花标记盖掉
  UPDATE styles SET version = version + 1 WHERE id IN (SELECT style_id FROM materials WHERE print = 1);
  `,
  // v11：使用部位按物料行（色组）各填；货号有自己的业务员、面料成分（真实）。印花改按颜色里有没有 # 认，materials.print 列留着不用
  `
  ALTER TABLE material_lines ADD COLUMN part TEXT NOT NULL DEFAULT '';
  UPDATE material_lines SET part = COALESCE((SELECT m.part FROM materials m WHERE m.id = material_lines.material_id), '');
  ALTER TABLE styles ADD COLUMN salesperson TEXT NOT NULL DEFAULT '';
  UPDATE styles SET salesperson = COALESCE((SELECT c.salesperson FROM contracts c WHERE c.id = styles.contract_id), '');
  ALTER TABLE styles ADD COLUMN composition_real TEXT NOT NULL DEFAULT '';
  -- 开着的老页面（不带这些字段）保存时提示刷新，不会把部位盖掉
  UPDATE styles SET version = version + 1;
  `,
  // v12：一张采购合同能分几批入库（入库单号 = 第一批的号 + A/B/C…）：receipts = [{ date, rows }]，第一批从老的 received_on / received 搬过来，
  // 老列留着不用；receipt_no 还是第一批的号。季节能手填上一季的总件数（系统里没有上一季时算「较上季」用）
  (db) => {
    db.exec(`ALTER TABLE purchase_orders ADD COLUMN receipts TEXT NOT NULL DEFAULT '[]';
             ALTER TABLE contracts ADD COLUMN prev_total REAL;`);
    const set = db.prepare("UPDATE purchase_orders SET receipts = ? WHERE id = ?");
    for (const r of db.prepare("SELECT id, received_on, received FROM purchase_orders WHERE received_on <> '' OR received NOT IN ('', '[]')").all()) {
      set.run(JSON.stringify([{ date: r.received_on, rows: JSON.parse(r.received || "[]") }]), r.id);
    }
  },
  // v13：附加费用改在物料每行单价后面填（fee），带一句备注（fee_note）；出库各批里以前填的附加费用加起来搬过来，批次里的清掉
  (db) => {
    db.exec(`ALTER TABLE material_lines ADD COLUMN fee REAL;
             ALTER TABLE material_lines ADD COLUMN fee_note TEXT NOT NULL DEFAULT '';`);
    const set = db.prepare("UPDATE material_lines SET fee = ?, extra_fee = NULL, batches = ? WHERE rowid = ?");
    const touched = new Set();
    for (const r of db.prepare(`SELECT l.rowid AS id, l.batches, l.extra_fee, m.style_id FROM material_lines l JOIN materials m ON m.id = l.material_id
                                WHERE l.extra_fee IS NOT NULL`).all()) {
      const bs = JSON.parse(r.batches || "[]");
      let fee = null;
      for (const b of bs) if (b.extraFee !== null && b.extraFee !== undefined) { fee = (fee || 0) + Number(b.extraFee); b.extraFee = null; }
      if (!bs.length) fee = r.extra_fee; // 老数据：一行一个附加费用，没分批
      set.run(fee === null ? null : Math.round(fee * 100) / 100, JSON.stringify(bs), r.id);
      touched.add(r.style_id);
    }
    // 开着的老页面保存时提示刷新，不会把搬过来的附加费用盖掉
    const bump = db.prepare("UPDATE styles SET version = version + 1 WHERE id = ?");
    for (const id of touched) bump.run(id);
  },
  // 入库单号、出库单号改成 字 + 季节 + 合同号（入FW2728ML007、出FW2728ML007），以前排的流水号一起换掉
  (db) => {
    const { slipNo } = require("../domain/slip-no");
    const set = db.prepare("UPDATE purchase_orders SET receipt_no = ?, out_nos = ? WHERE id = ?");
    for (const r of db.prepare(`SELECT p.id, p.po_no, p.receipt_no, p.out_nos, c.contract_no FROM purchase_orders p
                                JOIN contracts c ON c.id = p.contract_id`).all()) {
      const outs = JSON.parse(r.out_nos || "{}");
      for (const f of Object.keys(outs)) outs[f] = slipNo("出", r.contract_no, r.po_no);
      set.run(r.receipt_no ? slipNo("入", r.contract_no, r.po_no) : "", JSON.stringify(outs), r.id);
    }
  },
  // 物料图片：跟款式图同一张表，material_id 有值的是某条物料的图（一条物料一张）。
  // 不挂外键：物料每次保存是删了重插（id 不变），挂外键图会跟着被删
  `ALTER TABLE style_images ADD COLUMN material_id TEXT;
   CREATE INDEX idx_material_images ON style_images(material_id);`,
  // v16：颜色管理只记「中文颜色 ↔ 意大利颜色」一对一对（settings.color_pairs，一个意大利文可以对几个中文）；色组另存中文颜色 name_zh
  //      （name 还是意大利文，导出都用它）。对照表从李娜那张表里抽的 31 对开头；老色组的意大利文对得上的补上中文（取第一对）
  (db) => {
    db.exec("ALTER TABLE style_colors ADD COLUMN name_zh TEXT NOT NULL DEFAULT ''");
    const pairs = [
      { zh: "192#琉璃蓝", it: "BLU RIVIERA" }, { zh: "86#曙光粉", it: "ROSA POLVERE" }, { zh: "223#暗蓝", it: "BLU NAVY" },
      { zh: "268#香芋", it: "GLICINE" }, { zh: "381#千禧粉", it: "ROSA POLVERE" }, { zh: "462#新禾绿", it: "VERDE ACQUAMARINA" },
      { zh: "471#砂岩卡其", it: "SABBIA" }, { zh: "02#米色", it: "PANNA" }, { zh: "311#伊顿蓝", it: "AZZURRO" },
      { zh: "246#子夜蓝", it: "BLU PROFONDO" }, { zh: "233#蔚蓝", it: "CERULEO" }, { zh: "459#爱丽丝蓝", it: "GHIACCIO" },
      { zh: "455#奶昔粉", it: "LILLA" }, { zh: "451#稻花黄", it: "VERDE ACIDO" }, { zh: "318#白卡其", it: "BEIGE" },
      { zh: "195#巧克力", it: "CIOCCOLATO" }, { zh: "460#深邃蓝", it: "BLU COBALTO" }, { zh: "470#鸽血红", it: "ROSSO SCURO" },
      { zh: "466#咸菜绿", it: "VERDE FOGLIA" }, { zh: "01#白", it: "BIANCO" }, { zh: "469#古铜色", it: "CIOCCOLATO" },
      { zh: "144#贝壳粉", it: "ROSA" }, { zh: "05#黑色", it: "NERO" }, { zh: "236#深青苔绿", it: "VERDE" },
      { zh: "422#牛皮红棕", it: "CUOIO" }, { zh: "60#瓦蓝", it: "BLU" }, { zh: "303#极地蓝", it: "CARTA DA ZUCCHERO" },
      { zh: "454#麂皮棕", it: "NOCCIOLA" }, { zh: "448#幻影灰", it: "GRIGIO LUNARE" }, { zh: "465#国防绿", it: "VERDE OLIV" },
      { zh: "313#云杉蓝", it: "VERDE" },
    ];
    db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('color_pairs', ?, ?)").run(JSON.stringify(pairs), Date.now());
    const set = db.prepare("UPDATE style_colors SET name_zh = ? WHERE name = ? AND name_zh = ''");
    for (const p of pairs) set.run(p.zh, p.it); // 只补还空着的：同一个意大利文取第一对
    // 开着的老页面（不带中文颜色）保存时提示刷新，不会把补上的中文清掉
    db.exec("UPDATE styles SET version = version + 1 WHERE id IN (SELECT style_id FROM style_colors WHERE name_zh <> '')");
  },
  // v17：退库搬到出库（物料行上的负出库批），入库里以前测试用的退库批删掉
  (db) => { require("./drop-returns").dropTestReturns(db); },
  // v18：出库单号改成一张合同按先后 A、B、C…（不再按工厂 -2），重新排；退库号改成 退 + 合同的号 + -1、-2…（照日期、原号排）
  (db) => {
    const { slipNo } = require("../domain/slip-no");
    db.exec("UPDATE purchase_orders SET out_nos = '{}'");
    const main = new Map(db.prepare(`SELECT p.id, p.po_no, c.contract_no FROM purchase_orders p JOIN contracts c ON c.id = p.contract_id`).all()
      .map((r) => [r.id, slipNo("退", r.contract_no, r.po_no)]));
    const lines = db.prepare("SELECT rowid AS rid, batches FROM material_lines WHERE batches LIKE '%\"ret\":true%'").all()
      .map((r) => ({ ...r, list: JSON.parse(r.batches) }));
    const olds = new Map(); // po → 原号 → 最早日期
    for (const l of lines) for (const b of l.list) {
      if (!b.ret || !b.no || !main.has(b.po)) continue;
      if (!olds.has(b.po)) olds.set(b.po, new Map());
      const m = olds.get(b.po), d = b.date || "9999";
      if (!m.has(b.no) || d < m.get(b.no)) m.set(b.no, d);
    }
    const to = new Map();
    for (const [po, m] of olds) [...m].sort(([a, da], [b, db2]) => da.localeCompare(db2) || a.localeCompare(b, "zh-CN", { numeric: true }))
      .forEach(([no], i) => to.set(`${po}\n${no}`, `${main.get(po)}-${i + 1}`));
    const set = db.prepare("UPDATE material_lines SET batches = ? WHERE rowid = ?");
    for (const l of lines) {
      let hit = false;
      for (const b of l.list) { const n = b.ret && to.get(`${b.po}\n${b.no}`); if (n && n !== b.no) { b.no = n; hit = true; } }
      if (hit) set.run(JSON.stringify(l.list), l.rid);
    }
    db.exec("UPDATE styles SET version = version + 1 WHERE id IN (SELECT style_id FROM materials WHERE id IN (SELECT material_id FROM material_lines WHERE batches LIKE '%\"ret\":true%'))");
  },
  // v19：物料「数量按」多一种 pack（按分数，外箱贴、条形码）。SQLite 改不了 CHECK，照官方办法重建表（关外键做，做完查一遍）
  Object.assign((db) => {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'materials'").get();
    const next = sql.replace("CHECK (basis IN ('color', 'all', 'bag', 'box'))", "CHECK (basis IN ('color', 'all', 'bag', 'box', 'pack'))")
      .replace(/^CREATE TABLE materials\b/, "CREATE TABLE materials_new");
    if (next === sql || !next.includes("materials_new")) throw new Error("materials 表结构跟预想的不一样");
    db.exec(next);
    db.exec("INSERT INTO materials_new SELECT * FROM materials; DROP TABLE materials; ALTER TABLE materials_new RENAME TO materials;");
    db.exec("CREATE INDEX idx_materials_style ON materials(style_id, seq);");
    const bad = db.prepare("PRAGMA foreign_key_check(material_lines)").all(); // 只查重建牵连到的，别的表老毛病不该拦住启动
    if (bad.length) throw new Error(`外键对不上 ${bad.length} 条`);
  }, { noFk: true }),
  // v20：导入进来的工费没带供应商（服装工厂），补上
  "UPDATE materials SET supplier = (SELECT factory FROM styles WHERE styles.id = materials.style_id) WHERE kind = 'labor';",
  // v21：条形码、尺码贴一定按尺码订货，已经录好的一起改；版本号 +1，开着的旧页面不会再存回去
  `UPDATE styles SET version = version + 1 WHERE id IN (SELECT style_id FROM materials WHERE by_size = 0 AND kind NOT IN ('fabric', 'labor') AND (label LIKE '%条形码%' OR label LIKE '%尺码贴%'));
   UPDATE materials SET by_size = 1 WHERE by_size = 0 AND kind NOT IN ('fabric', 'labor') AND (label LIKE '%条形码%' OR label LIKE '%尺码贴%');`,
  // v22：冲（质量不行，退回供应商的）：[{ no, date, rows: [{ kind, name, color, unit, styleId, price, qty, sizes, … }] }]，数记正的
  "ALTER TABLE purchase_orders ADD COLUMN backs TEXT NOT NULL DEFAULT '[]';",
  // v23：只有胶袋（或只有纸盒）的货号，导入时工费的数量依据认成了「全部订单」，照决算标记改回胶袋 / 纸盒
  `UPDATE styles SET version = version + 1 WHERE id IN (SELECT style_id FROM materials WHERE kind = 'labor' AND basis = 'all' AND in_bag_cost <> in_box_cost);
   UPDATE materials SET basis = CASE in_bag_cost WHEN 1 THEN 'bag' ELSE 'box' END WHERE kind = 'labor' AND basis = 'all' AND in_bag_cost <> in_box_cost;`,
];

/** { S: "30cm", M: "32 cm" } → { specs: { S: "30", M: "32" }, unit: "cm" }；不是每个都是「数字 + 同一个单位」就不拆（返回 null） */
function splitSpecUnit(specs) {
  const out = {};
  let unit = null;
  for (const [size, v] of Object.entries(specs)) {
    const m = /^(\d+(?:\.\d+)?)\s*(\D{1,10}?)\s*$/.exec(String(v));
    if (!m || (unit !== null && m[2] !== unit)) return null;
    unit = m[2];
    out[size] = m[1];
  }
  return unit ? { specs: out, unit } : null;
}

function migrate(db) {
  const current = db.prepare("PRAGMA user_version").get().user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    const step = MIGRATIONS[v];
    // 重建表的那几步要关外键（不然删旧表会连带删掉物料行）；外键开关在事务里改不了，只能在外面
    if (step.noFk) db.exec("PRAGMA foreign_keys = OFF");
    try {
      db.tx(() => {
        if (typeof step === "function") step(db);
        else db.exec(step);
        db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    } finally {
      if (step.noFk) db.exec("PRAGMA foreign_keys = ON");
    }
    console.log(`[migrate] 数据库升级到 v${v + 1}`);
  }
}

module.exports = { migrate, MIGRATIONS, splitSpecUnit };
