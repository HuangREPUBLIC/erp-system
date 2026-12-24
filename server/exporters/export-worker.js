"use strict";
// 整个订单的导出在单独的线程里跑：要好几秒，在主线程里别人都得等着；内存不够也只是这一次导出失败，不会把整个服务带倒。
const path = require("node:path");
const { parentPort, workerData: { config, q, user } } = require("node:worker_threads");
const { openDb } = require("../db/connection");
const { createRepositories } = require("../repositories");
const { createServices } = require("../services");

const db = openDb(path.join(config.dataDir, "erp.db"));
db.exec("PRAGMA query_only = ON; BEGIN"); // 从头到尾读同一刻的数据：导到一半别人存了，各张表也不会一半新一半旧
createServices({ db, repos: createRepositories(db), config }).export.build("contract", q, user)
  .catch((e) => ({ status: e.status, error: e.status ? e.message : e.stack }))
  .then((out) => { db.close(); parentPort.postMessage(out, out.buffer ? [out.buffer.buffer] : []); }); // 文件直接交过去，不再复制一份
