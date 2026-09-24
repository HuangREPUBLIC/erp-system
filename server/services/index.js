"use strict";
// 把所有 service 建好放一起，路由通过它调用业务。
const { createAuthService } = require("./auth.service");
const { createUsersService } = require("./users.service");
const { createContractsService } = require("./contracts.service");
const { createStylesService } = require("./styles.service");
const { createPushService } = require("./push.service");
const { createNotifyService } = require("./notify.service");
const { createReviewService } = require("./review.service");
const { createExportService } = require("./export.service");
const { createImportService } = require("../importers/import.service");

function createServices({ db, repos, config }) {
  const auth = createAuthService({ repos, config });
  const users = createUsersService({ repos, auth });
  const styles = createStylesService({ db, repos });
  const contracts = createContractsService({ db, repos, styles });
  const push = createPushService({ repos, config });
  const notify = createNotifyService({ repos, push });
  const review = createReviewService({ db, repos, styles, notify });
  const exporter = createExportService({ repos, styles, contracts });
  const importer = createImportService({ repos, styles, contracts });
  return { auth, users, styles, contracts, push, notify, review, export: exporter, importer };
}

module.exports = { createServices };
