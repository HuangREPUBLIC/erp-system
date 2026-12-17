"use strict";
// 登录、当前用户、自己改密码。
const express = require("express");
const asyncHandler = require("../middleware/async-handler");

function createAuthRoutes({ services, mw }) {
  const r = express.Router();

  r.post("/login", asyncHandler(async (req, res) => {
    res.json(await services.auth.login(req.body.phone, req.body.password));
  }));

  r.get("/me", mw.authRequired, (req, res) => {
    res.json({ user: services.auth.userPublic(req.user) });
  });

  r.post("/password", mw.authRequired, asyncHandler(async (req, res) => {
    await services.users.changeOwnPassword(req.user, req.body.oldPassword, req.body.newPassword);
    res.json({ ok: true, token: services.auth.tokenFor(req.user.id) });
  }));

  return r;
}

module.exports = { createAuthRoutes };
