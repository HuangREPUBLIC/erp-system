"use strict";
// 导入 Excel、导出整个合同很吃内存，服务器内存小（跟另外几个系统共用），同一时间只让跑一个。
const { HttpError } = require("../errors");

let busy = false;

/** 导出：有别的在跑就提示稍后再试 */
function oneAtATime(req, res, next) {
  if (busy) return next(new HttpError(429, "正在处理别的导入或导出，请过几秒再试"));
  busy = true;
  res.once("close", () => { busy = false; });
  next();
}

/** 导入（后台跑）：排队等前面的真停下来再开始，取消了就不等；返回放锁的函数 */
async function acquire(signal) {
  while (busy) {
    if (signal.aborted) throw new HttpError(400, "已取消导入");
    await new Promise((r) => setTimeout(r, 200));
  }
  if (signal.aborted) throw new HttpError(400, "已取消导入");
  busy = true;
  return () => { busy = false; };
}

module.exports = { oneAtATime, acquire };
