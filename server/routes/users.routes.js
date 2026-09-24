"use strict";
// 员工管理（仅管理员）。
const express = require("express");

function createUsersRoutes({ services, mw }) {
  const r = express.Router();
  r.use(mw.adminRequired);

  r.get("/", (req, res) => res.json({ users: services.users.list() }));

  r.post("/", (req, res) => res.json({ user: services.users.create(req.body) }));

  r.patch("/:id", (req, res) => res.json({ user: services.users.update(req.params.id, req.body, req.user) }));

  r.post("/:id/password", (req, res) => {
    services.users.resetPassword(req.params.id, req.body.password);
    res.json({ ok: true });
  });

  return r;
}

module.exports = { createUsersRoutes };
