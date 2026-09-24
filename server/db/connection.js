"use strict";
// 打开 SQLite（Node 内置 node:sqlite，跟报销/跟单系统同一套），并挂一个事务帮手 db.tx(fn)。
const { DatabaseSync } = require("node:sqlite");

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
  `);
  // 整份货号保存要删旧子表再插新的，必须一个事务里完成，否则中途失败会留下半份数据。
  // 可以嵌套：里层直接并进外层事务（导入时整批货号一个事务，要么全进要么全不进）。
  let depth = 0;
  db.tx = (fn) => {
    if (depth > 0) return fn();
    db.exec("BEGIN IMMEDIATE");
    depth++;
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      depth--;
    }
  };
  return db;
}

module.exports = { openDb };
