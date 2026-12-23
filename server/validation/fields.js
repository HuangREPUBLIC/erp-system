"use strict";
// 通用字段校验：不合格直接抛 400，提示里带上字段名，前端原样显示。
const { HttpError, badRequest } = require("../errors");

/** 文字：去首尾空格；required 时不能为空；超长报错 */
function text(value, label, { required = false, max = 200 } = {}) {
  const s = value == null ? "" : String(value).trim();
  if (required && !s) throw badRequest(`请填写${label}`);
  if (s.length > max) throw new HttpError(400, `${label}太长了（最多 ${max} 个字）`, { max });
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

/** 数字：空着返回 null；默认不能为负（业务里没有负的数量、单价、费用） */
function number(value, label, { min = 0, max = 1e9, integer = false } = {}) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) throw badRequest(`${label}应为数字`);
  if (n < min) throw badRequest(min === 0 ? `${label}不能为负数` : `${label}不能小于 ${min}`);
  if (n > max) throw badRequest(`${label}太大了`);
  if (integer && !Number.isInteger(n)) throw badRequest(`${label}应为整数`);
  return n;
}

module.exports = { text, phone, password, oneOf, number };
