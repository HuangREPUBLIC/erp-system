"use strict";
// 业务错误：service 里 throw，错误中间件按 status 原样返回中文提示给前端。

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra || null;
  }
}

const badRequest = (msg) => new HttpError(400, msg);
const unauthorized = (msg = "请先登录") => new HttpError(401, msg);
const forbidden = (msg = "没有权限") => new HttpError(403, msg);
const notFound = (msg = "找不到这条数据") => new HttpError(404, msg);
const conflict = (msg, extra) => new HttpError(409, msg, extra);

module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound, conflict };
