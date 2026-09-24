"use strict";
// 把所有 repository 建好放一起，service 通过它拿数据。
const { createUsersRepo } = require("./users.repo");
const { createSettingsRepo } = require("./settings.repo");

function createRepositories(db) {
  return {
    users: createUsersRepo(db),
    settings: createSettingsRepo(db),
  };
}

module.exports = { createRepositories };
