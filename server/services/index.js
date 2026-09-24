"use strict";
// 把所有 service 建好放一起，路由通过它调用业务。
const { createAuthService } = require("./auth.service");
const { createUsersService } = require("./users.service");
const { createContractsService } = require("./contracts.service");

function createServices({ db, repos, config }) {
  const auth = createAuthService({ repos, config });
  const users = createUsersService({ repos, auth });
  const contracts = createContractsService({ db, repos });
  return { auth, users, contracts };
}

module.exports = { createServices };
