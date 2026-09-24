"use strict";
// 员工管理（仅管理员）：加人、改姓名/手机号/角色、重置密码、停用/启用。

LOADERS.users = async () => {
  if (!isAdmin()) return;
  state.users = (await api("GET", "/users")).users;
};

const ROLE_OPTS = [["operator", "操作员"], ["admin", "管理员"]];
const roleSelect = (id, cur) => `<label class="m-field"><span>角色</span><select class="in" id="${id}">
  ${ROLE_OPTS.map(([v, t]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${t}</option>`).join("")}</select></label>`;

function vUsers() {
  if (!isAdmin()) return emptyHtml("只有管理员能管理员工", "users");
  const list = state.users;
  if (!list) return skeletonHtml(4);
  return `<section class="group"><div class="group-title">员工 · ${list.filter((u) => u.active).length} 人在用<span class="right">
      <button class="link-btn" onclick="A.addUser()">＋ 加员工</button></span></div>
    <div class="card">${list.map((u) => `<div class="row-item tap${u.active ? "" : " inactive"}" role="button" tabindex="0" onclick="A.editUser('${u.id}')">
      <span class="avatar sm">${esc(shortName(u.name))}</span>
      <div class="row-main"><div class="row-label">${esc(u.name)}
        <span class="tag${u.isAdmin ? "" : " grey"}">${esc(u.roleLabel)}</span>${u.active ? "" : `<span class="tag off">已停用</span>`}</div>
        <div class="row-sub num">${esc(u.phone)}</div></div><span class="chev">›</span></div>`).join("")}</div>
    <div class="hint">管理员能管员工账号；录入、导入、导出大家都一样。停用后这个人就登录不了了，改过的记录照样保留。</div></section>`;
}

Object.assign(A, {
  addUser() {
    modal({
      title: "加员工",
      html: mField("u-name", "姓名", "") + mField("u-phone", "手机号（登录用）", "", `inputmode="tel"`)
        + mField("u-pass", "初始密码（至少 6 位）", "", `type="text" autocomplete="off"`) + roleSelect("u-role", "operator"),
      okText: "添加",
      onOk: () => act(() => api("POST", "/users", {
        name: val("u-name"), phone: val("u-phone"), password: $("u-pass").value, role: val("u-role"),
      }), "已添加，现在就能登录"),
    });
  },

  editUser(id) {
    const u = state.users.find((x) => x.id === id);
    if (!u) return;
    const self = u.id === me().id;
    modal({
      title: `修改 ${u.name}`,
      html: mField("u-name", "姓名", u.name) + mField("u-phone", "手机号", u.phone, `inputmode="tel"`) + roleSelect("u-role", u.role)
        + `<div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button type="button" class="act-btn" onclick="A.resetPassword('${u.id}')">${icon("key")}重置密码</button>
          ${self ? "" : `<button type="button" class="act-btn ${u.active ? "danger" : ""}" onclick="A.toggleUser('${u.id}')">${u.active ? "停用" : "重新启用"}</button>`}</div>`,
      okText: "保存",
      onOk: () => act(() => api("PATCH", `/users/${u.id}`, { name: val("u-name"), phone: val("u-phone"), role: val("u-role") }), "已保存"),
    });
  },

  resetPassword(id) {
    const u = state.users.find((x) => x.id === id);
    modal({
      title: `重置 ${u.name} 的密码`,
      html: mField("u-newpass", "新密码（至少 6 位）", "", `type="text" autocomplete="off"`),
      okText: "重置",
      onOk: async () => { await api("POST", `/users/${id}/password`, { password: $("u-newpass").value }); toast("密码已重置"); },
    });
  },

  toggleUser(id) {
    const u = state.users.find((x) => x.id === id);
    modal({
      title: u.active ? `停用 ${u.name}？` : `重新启用 ${u.name}？`,
      body: u.active ? "停用后这个人就登录不了了，已经登录的也会被退出。" : "启用后可以用原来的手机号和密码登录。",
      danger: u.active, okText: u.active ? "停用" : "启用",
      onOk: () => act(() => api("PATCH", `/users/${id}`, { active: !u.active }), u.active ? "已停用" : "已启用"),
    });
  },
});
