"use strict";
// 打开 SQLite（Node 内置 node:sqlite，跟报销/跟单系统同一套），并挂一个事务帮手 db.tx(fn)。
const { DatabaseSync } = require("node:sqlite");

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
  `);
  // 整份货号保存要删旧子表再插新的，必须一个事务里完成，否则中途失败会留下半份数据。
  // 不支持嵌套：只在 service 的最外层调用。
  db.tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  return db;
}

module.exports = { openDb };
