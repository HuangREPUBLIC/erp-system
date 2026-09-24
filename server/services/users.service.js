"use strict";
// 员工管理：加人、改资料、停用、重置密码、自己改密码。至少保留一个在职管理员。
const { badRequest, notFound } = require("../errors");
const { uid } = require("../utils/ids");
const V = require("../validation/fields");

const ROLES = ["admin", "operator"];

function createUsersService({ repos, auth }) {
  const users = repos.users;

  function assertPhoneFree(phone, exceptId) {
    const other = users.byPhone(phone);
    if (other && other.id !== exceptId) throw badRequest("这个手机号已经有人用了");
  }

  return {
    list: () => users.list().map(auth.userPublic),

    create(input) {
      const u = {
        id: uid(),
        name: V.text(input.name, "姓名", { required: true, max: 20 }),
        phone: V.phone(input.phone),
        role: V.oneOf(input.role || "operator", ROLES, "角色"),
        passwordHash: auth.hashPassword(V.password(input.password)),
      };
      assertPhoneFree(u.phone);
      users.insert(u);
      return auth.userPublic(users.byId(u.id));
    },

    update(id, input, actor) {
      const cur = users.byId(id);
      if (!cur) throw notFound("找不到这个员工");
      const next = {
        name: input.name !== undefined ? V.text(input.name, "姓名", { required: true, max: 20 }) : cur.name,
        phone: input.phone !== undefined ? V.phone(input.phone) : cur.phone,
        role: input.role !== undefined ? V.oneOf(input.role, ROLES, "角色") : cur.role,
        active: input.active !== undefined ? !!input.active : cur.active,
      };
      if (id === actor.id && !next.active) throw badRequest("不能停用自己");
      // 这个人本来是在职管理员、改完不再是，就要看还剩不剩别的管理员
      const losingAdmin = cur.role === "admin" && cur.active && (next.role !== "admin" || !next.active);
      if (losingAdmin && users.listActiveAdmins().length <= 1) throw badRequest("至少要保留一个管理员");
      assertPhoneFree(next.phone, id);
      users.update(id, next);
      return auth.userPublic(users.byId(id));
    },

    resetPassword(id, password) {
      if (!users.byId(id)) throw notFound("找不到这个员工");
      users.setPassword(id, auth.hashPassword(V.password(password)));
    },

    async changeOwnPassword(user, oldPassword, newPassword) {
      const ok = await auth.verifyPassword(oldPassword || "", user.passwordHash);
      if (!ok) throw badRequest("原密码不对");
      users.setPassword(user.id, auth.hashPassword(V.password(newPassword)));
    },
  };
}

module.exports = { createUsersService, ROLES };
