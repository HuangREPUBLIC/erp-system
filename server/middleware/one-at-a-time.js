"use strict";
// 导入 Excel、导出整个合同很吃内存，服务器内存小（跟另外几个系统共用），同一时间只让跑一个，其余的提示稍后再试。
const { HttpError } = require("../errors");

let busy = false;

function oneAtATime(req, res, next) {
  if (busy) return next(new HttpError(429, "正在处理别的导入或导出，请过几秒再试"));
  busy = true;
  res.once("close", () => { busy = false; });
  next();
}

module.exports = { oneAtATime };
