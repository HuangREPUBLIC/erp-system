"use strict";
// 把所有 service 建好放一起，路由通过它调用业务。
const { createAuthService } = require("./auth.service");
const { createUsersService } = require("./users.service");

function createServices({ db, repos, config }) {
  const auth = createAuthService({ repos, config });
  const users = createUsersService({ repos, auth });
  return { auth, users };
}

module.exports = { createServices };
