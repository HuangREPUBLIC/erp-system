"use strict";
// 通用字段校验：不合格直接抛 400，提示里带上字段名，前端原样显示。
const { badRequest } = require("../errors");

/** 文字：去首尾空格；required 时不能为空；超长报错 */
function text(value, label, { required = false, max = 200 } = {}) {
  const s = value == null ? "" : String(value).trim();
  if (required && !s) throw badRequest(`请填写${label}`);
  if (s.length > max) throw badRequest(`${label}太长了（最多 ${max} 个字）`);
  return s;
}

/** 大陆手机号 11 位 */
function phone(value) {
  const s = String(value == null ? "" : value).replace(/\s+/g, "");
  if (!/^1\d{10}$/.test(s)) throw badRequest("手机号应为 11 位数字");
  return s;
}

function password(value) {
  const s = String(value == null ? "" : value);
  if (s.length < 6) throw badRequest("密码至少 6 位");
  if (s.length > 64) throw badRequest("密码太长了");
  return s;
}

/** 从枚举里取值，不在枚举里报错 */
function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) throw badRequest(`${label}不对`);
  return value;
}

module.exports = { text, phone, password, oneOf };
