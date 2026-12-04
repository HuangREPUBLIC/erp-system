"use strict";
// 统一错误响应：业务错误原样给中文提示；其他错误只回一句通用提示，细节进服务器日志。
const { HttpError } = require("../errors");

function apiNotFound(req, res) {
  res.status(404).json({ error: "接口不存在" });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
  }
  if (err.type === "entity.too.large") return res.status(413).json({ error: "提交的数据太大" });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "请求格式不对" });
  if (err.name === "MulterError") return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "文件太大" : "上传的文件不对" });
  console.error(`[error] ${req.method} ${req.originalUrl}`, err);
  res.status(500).json({ error: "服务器出错了，请稍后再试" });
}

module.exports = { apiNotFound, errorHandler };
