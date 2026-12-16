#!/usr/bin/env node
"use strict";
// 从备份把下拉词库（面料成分、工厂、供应商、颜色……）找回来，并进现在的库，别的数据不动。
// 用法：node scripts/keep-words.js <解压后的备份.db> <现在的库.db>
const { DatabaseSync } = require("node:sqlite");
const { createSettingsRepo } = require("../server/repositories/settings.repo");

const [from, to] = process.argv.slice(2);
if (!from || !to) { console.error("用法：node scripts/keep-words.js <备份.db> <现在的库.db>"); process.exit(1); }
const old = createSettingsRepo(new DatabaseSync(from, { readOnly: true })).suggestions(false);
const live = createSettingsRepo(new DatabaseSync(to));
const out = live.keep(live.suggestions(false), old);
console.log(`已并入。面料成分（唛头）下拉现在有 ${out.composition.length} 条：`);
for (const v of out.composition) console.log(`  ${v}`);
