"use strict";
// 审核流转：草稿 →提交→ 待审核 →通过→ 已通过；待审核 →驳回→ 草稿；待审核 →提交人撤回→ 草稿；已通过 →管理员撤回审核→ 草稿。
// 每一步都核对版本号、写操作记录、通知相关的人。
const { badRequest, conflict, forbidden } = require("../errors");
const V = require("../validation/fields");
const { computeStyle } = require("../../shared/calc");

const STATUS_LABEL = { draft: "草稿", pending: "待审核", approved: "已通过" };

function createReviewService({ db, repos, styles: stylesService, notify }) {
  const { styles, users, oplog, contracts } = repos;

  /** 取货号并检查状态和版本号 */
  function load(id, version, fromStatus) {
    const s = stylesService.mustGet(id);
    if (s.status !== fromStatus) {
      throw conflict(`货号现在是「${STATUS_LABEL[s.status]}」，不能这样操作，请刷新`);
    }
    if (Number(version) !== s.version) throw conflict("数据已被别人修改，请刷新", { version: s.version });
    return s;
  }

  function transit(s, patch, user, action, detail = "") {
    db.tx(() => {
      if (!styles.updateStatus(s.id, patch, s.version)) throw conflict("数据已被别人修改，请刷新");
      contracts.touch(s.contractId);
      oplog.add({ contractId: s.contractId, styleId: s.id, user, action, detail: detail || s.artNo });
    });
  }

  const adminIds = () => users.listActiveAdmins().map((u) => u.id);
  const requireAdmin = (user) => {
    if (user.role !== "admin") throw forbidden("只有管理员能审核");
  };

  return {
    submit(id, version, user) {
      const s = load(id, version, "draft");
      transit(s, { status: "pending", submittedBy: user.id, submittedAt: Date.now() }, user, "提交审核");
      notify.send(adminIds(), { styleId: id, text: `${user.name} 提交了货号 ${s.artNo}，等待审核` }, user.id);
      return stylesService.get(id);
    },

    withdraw(id, version, user) {
      const s = load(id, version, "pending");
      if (s.submittedBy !== user.id) throw forbidden("只有提交人能撤回");
      transit(s, { status: "draft" }, user, "撤回提交");
      return stylesService.get(id);
    },

    approve(id, version, user) {
      requireAdmin(user);
      const s = load(id, version, "pending");
      transit(s, { status: "approved", submittedBy: s.submittedBy, submittedAt: s.submittedAt, reviewedBy: user.id, reviewedAt: Date.now() }, user, "审核通过");
      notify.send([s.submittedBy], { styleId: id, text: `${user.name} 通过了货号 ${s.artNo}，可以导出了` }, user.id);
      return stylesService.get(id);
    },

    reject(id, version, reason, user) {
      requireAdmin(user);
      const why = V.text(reason, "驳回原因", { required: true, max: 200 });
      const s = load(id, version, "pending");
      transit(s, { status: "draft", rejectReason: why, submittedBy: s.submittedBy, submittedAt: s.submittedAt, reviewedBy: user.id, reviewedAt: Date.now() }, user, "驳回", why);
      notify.send([s.submittedBy], { styleId: id, text: `${user.name} 驳回了货号 ${s.artNo}：${why}` }, user.id);
      return stylesService.get(id);
    },

    reopen(id, version, user) {
      requireAdmin(user);
      const s = load(id, version, "approved");
      transit(s, { status: "draft", submittedBy: s.submittedBy, submittedAt: s.submittedAt }, user, "撤回审核");
      notify.send([s.submittedBy], { styleId: id, text: `${user.name} 撤回了货号 ${s.artNo} 的审核，可以修改了` }, user.id);
      return stylesService.get(id);
    },

    /** 审核列表：所有待审核货号，带合同号、提交人、件数和决算 */
    pending(user) {
      requireAdmin(user);
      return styles.listPending().map((row) => {
        const c = computeStyle(stylesService.loadDoc(row.id));
        return { ...row, total: c.cut.total, boxes: c.totalBoxes, bagCost: c.costing.bagCost, boxCost: c.costing.boxCost };
      });
    },
  };
}

module.exports = { createReviewService, STATUS_LABEL };
