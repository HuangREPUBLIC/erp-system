"use strict";
// 登录校验：authRequired 把在职账号放进 req.user；adminRequired 再要求是管理员。
const { unauthorized, forbidden } = require("../errors");

function createAuthMiddleware(auth) {
  function authRequired(req, res, next) {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : null;
    if (!token) return next(unauthorized());
    const user = auth.userFromToken(token);
    if (!user) return next(unauthorized("登录已失效，请重新登录"));
    req.user = user;
    next();
  }

  function adminRequired(req, res, next) {
    authRequired(req, res, () => {
      if (req.user.role !== "admin") return next(forbidden("只有管理员能操作"));
      next();
    });
  }

  return { authRequired, adminRequired };
}

module.exports = { createAuthMiddleware };
