"use strict";
// 随机 id：12 位 base64url，够用且不暴露数量和顺序。
const crypto = require("crypto");

const uid = () => crypto.randomBytes(9).toString("base64url");

module.exports = { uid };
