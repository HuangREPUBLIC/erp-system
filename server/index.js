"use strict";
// 启动入口：读配置 → 组装服务 → 监听端口。
const { loadConfig } = require("./config");
const { createApp } = require("./app");

const config = loadConfig();
const { app } = createApp(config);
app.listen(config.port, () => {
  console.log(`[erp] 已启动 http://localhost:${config.port}（数据目录 ${config.dataDir}）`);
});
