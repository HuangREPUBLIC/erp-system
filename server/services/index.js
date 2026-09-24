"use strict";
// 把所有 service 建好放一起，路由通过它调用业务。
const { createAuthService } = require("./auth.service");
const { createUsersService } = require("./users.service");
const { createContractsService } = require("./contracts.service");
const { createStylesService } = require("./styles.service");
const { createExportService } = require("./export.service");
const { createImportService } = require("../importers/import.service");

function createServices({ db, repos, config }) {
  const auth = createAuthService({ repos, config });
  const users = createUsersService({ repos, auth });
  const styles = createStylesService({ db, repos });
  const contracts = createContractsService({ db, repos, styles });
  const exporter = createExportService({ repos, styles, contracts });
  const importer = createImportService({ db, repos, styles, contracts });
  return { auth, users, styles, contracts, export: exporter, importer };
}

module.exports = { createServices };
