"use strict";
// Express 4 不会接住 async 函数里抛出的错误，包一层交给错误中间件，否则请求会一直挂着。
module.exports = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
