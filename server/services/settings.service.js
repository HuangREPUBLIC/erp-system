"use strict";
// 设置（谁都能改）：码型和尺码；包装管理（各种分数，所有订单共用一套）；录入页要的下拉提示（词库）一次拿全。
const { badRequest } = require("../errors");
const { uid } = require("../utils/ids");
const V = require("../validation/fields");
const { sizeName } = require("../validation/style-doc");
const { SIZE_GROUPS } = require("../../shared/sizes");

const MAX_GROUPS = 20;
const MAX_PER_GROUP = 60;
const MAX_PACKINGS = 12;

function readPacking(p, i) {
  return {
    id: (p && p.id) || null,
    seq: i + 1,
    name: V.text(p && p.name, "分数名称", { required: true, max: 30 }),
    code: V.text(p && p.code, "分数代码", { max: 10 }),
    pack: V.oneOf(p && p.pack, ["bag", "box"], "包装方式"),
    mode: V.oneOf(p && p.mode, ["ratio", "free"], "配比方式"),
  };
}

function createSettingsService({ db, repos }) {
  const { settings, packings, oplog } = repos;
  const sizeGroups = () => settings.get("size_groups") || SIZE_GROUPS;
  // 下拉提示要扫几张表：数据没变就用上次算的（每打开一个货号页都要拿一次）
  let cache = { version: null, suggest: null };

  return {
    sizeGroups,

    lookups() {
      const version = settings.dataVersion();
      if (cache.version !== version) cache = { version, suggest: settings.suggestions() };
      return { sizeGroups: sizeGroups(), suggest: cache.suggest };
    },

    packings: () => packings.listWithUsage(),

    /** 包装管理整体替换：带 id 的更新、不带的新增、没提到的删除（各货号在删掉的分数里填的数量一起删） */
    setPackings(list, user) {
      if (!Array.isArray(list) || list.length === 0) throw badRequest("至少要有一种分数");
      if (list.length > MAX_PACKINGS) throw badRequest(`分数最多 ${MAX_PACKINGS} 种`);
      const next = list.map(readPacking);
      const existing = new Map(packings.list().map((p) => [p.id, p]));
      db.tx(() => {
        for (const p of next) {
          if (p.id && existing.has(p.id)) {
            packings.update(p);
            existing.delete(p.id);
          } else {
            packings.insert({ ...p, id: uid() });
          }
        }
        for (const gone of existing.keys()) packings.remove(gone);
        oplog.add({ user, action: "修改包装管理", detail: next.map((p) => p.name).join("、") });
      });
      return packings.listWithUsage();
    },

    /** 整体替换码型；已经用在货号里的尺码删了也不影响那个货号（货号里存的是尺码名） */
    setSizeGroups(list, user) {
      if (!Array.isArray(list) || !list.length) throw badRequest("至少要有一个码型");
      if (list.length > MAX_GROUPS) throw badRequest(`码型最多 ${MAX_GROUPS} 个`);
      const names = new Set();
      const seen = new Set();
      const groups = list.map((g) => {
        const name = V.text(g && g.name, "码型名称", { required: true, max: 10 });
        if (names.has(name)) throw badRequest(`码型「${name}」重复了`);
        names.add(name);
        const sizes = (Array.isArray(g.sizes) ? g.sizes : []).map(sizeName);
        if (sizes.length > MAX_PER_GROUP) throw badRequest(`「${name}」的尺码太多了`);
        for (const s of sizes) {
          if (seen.has(s)) throw badRequest(`尺码「${s}」重复了`);
          seen.add(s);
        }
        return { name, sizes };
      });
      settings.set("size_groups", groups);
      oplog.add({ user, action: "修改码型", detail: groups.map((g) => `${g.name}(${g.sizes.length})`).join("、") });
      return groups;
    },
  };
}

module.exports = { createSettingsService };
