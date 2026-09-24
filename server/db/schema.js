"use strict";
// 建表与迁移。版本号存在 PRAGMA user_version，启动时从当前版本往后依次执行。
// 时间一律存毫秒时间戳；金额、单耗存 REAL，跟 Excel 同样的浮点算法，结果才能逐格对上。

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

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT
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

  -- 货号。驳回 = 回到 draft 并写 reject_reason；version 每次改动 +1，用来发现"别人刚改过"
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
    photo_id TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'approved')),
    reject_reason TEXT,
    submitted_by TEXT,
    submitted_at INTEGER,
    reviewed_by TEXT,
    reviewed_at INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (contract_id, art_no)
  );
  CREATE INDEX idx_styles_contract ON styles(contract_id, seq);
  CREATE INDEX idx_styles_status ON styles(status);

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
    by_size INTEGER NOT NULL DEFAULT 0,
    photo_id TEXT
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

  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    ext TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_by TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    style_id TEXT,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    read_at INTEGER
  );
  CREATE INDEX idx_notifications_user ON notifications(user_id, created_at);

  CREATE TABLE push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    keys TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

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
  CREATE INDEX idx_oplog_contract ON oplog(contract_id, id);
  `,
];

function migrate(db) {
  const current = db.prepare("PRAGMA user_version").get().user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.tx(() => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
    console.log(`[migrate] 数据库升级到 v${v + 1}`);
  }
}

module.exports = { migrate };
