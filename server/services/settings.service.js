"use strict";
// 设置：码型和尺码（谁都能改）；录入页要的下拉提示（词库）一次拿全。
const { badRequest } = require("../errors");
const V = require("../validation/fields");
const { sizeName } = require("../validation/style-doc");
const { SIZE_GROUPS } = require("../../shared/sizes");

const MAX_GROUPS = 20;
const MAX_PER_GROUP = 60;

function createSettingsService({ repos }) {
  const { settings, oplog } = repos;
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
