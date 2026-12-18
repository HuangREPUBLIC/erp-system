"use strict";
// 我的（电脑上叫个人中心）：个人信息、改密码、基础信息几页的入口（手机上从这里进，电脑上在侧边栏）、装到手机主屏 / 安装到电脑（下载 Windows 版 ERP-Setup.exe）、退出。

function vMine() {
  const m = me();
  const row = (ic, label, onclick, extra = "") => `<div class="row-item tap" role="button" tabindex="0" onclick="${onclick}">
    <span class="row-ic">${icon(ic)}</span><div class="row-main"><div class="row-label">${esc(label)}</div></div>${extra}<span class="chev">›</span></div>`;
  return `<section class="group"><div class="card card-pad"><div class="me-card">
      <span class="avatar">${esc(shortName(m.name))}</span>
      <div><div class="me-name">${esc(m.name)}</div>
        <div class="muted" style="font-size:var(--fs-sub)">${esc(m.phone)} · <span class="tag${m.isAdmin ? "" : " grey"}">${esc(m.roleLabel)}</span></div></div>
    </div></div></section>
    <section class="group"><div class="card">
      ${row("key", "修改密码", "A.changePassword()")}
      ${row("box", "包装管理", "go('packings')")}
      ${isAdmin() ? row("users", "员工管理", "go('users')") : ""}
      ${row("palette", "颜色管理", "go('colors')")}${row("fabric", "面料管理", "go('fabrics')")}${row("trim", "辅料管理", "go('trims')")}
      ${row("factory", "工厂管理", "go('factories')")}
      ${isStandalone() || /Electron\//.test(navigator.userAgent) ? "" : isMobileDevice() ? row("phone", "装到手机主屏", "A.install()")
        : row("desktop", "安装到电脑", "location.href='/download/ERP-Setup.exe'")}
    </div></section>
    <section class="group"><div class="card">${row("logout", "退出登录", "A.logout()")}</div></section>
    <div class="hint" style="text-align:center">${esc(COMPANY_NAME)} · ${esc(APP_NAME)}</div>`;
}

Object.assign(A, {
  changePassword() {
    modal({
      title: "修改密码",
      html: mField("pw-old", "原密码", "", `type="password" autocomplete="current-password"`)
        + mField("pw-new", "新密码（至少 6 位）", "", `type="password" autocomplete="new-password"`),
      okText: "保存",
      onOk: async () => {
        const r = await api("POST", "/password", { oldPassword: $("pw-old").value, newPassword: $("pw-new").value });
        if (r.token) { state.token = r.token; localStorage.setItem(TOKEN_KEY, r.token); }
        toast("密码已修改");
      },
    });
  },
});
