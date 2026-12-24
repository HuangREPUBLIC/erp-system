"use strict";
// 包装管理：各种分数（胶袋 / 纸盒 × 正配 / 非正配），所有订单共用一套。
// 页面是一张表；点「修改」在弹窗里增删改、排顺序，改的是草稿，点保存才提交。

const PACK_LABEL = { bag: "胶袋", box: "纸盒" };
const MODE_LABEL = { ratio: "正配", free: "非正配" };
let pkDraft = null;

LOADERS.packings = async () => {
  state.packings = (await api("GET", "/packings")).packings;
};

function vPackings() {
  const list = state.packings;
  if (!list) return skeletonHtml(4);
  return `<section class="group"><div class="group-title">分数 · ${list.length} 种<span class="right">
      <button class="act-btn" onclick="A.editPackings()">${icon("edit")}修改</button></span></div>
    <div class="card"><div class="tbl-wrap"><table class="tbl cards pk-tbl">
      <thead><tr><th>序号</th><th>名称</th><th>代码</th><th>包装</th><th>配比</th><th class="r">用到的货号</th></tr></thead>
      <tbody>${list.map((p, i) => `<tr>
        <td class="muted num t5">分数（${i + 1}）</td><td class="pk-n t1">${esc(p.name)}</td><td class="num t3" data-l="代码">${esc(p.code) || "—"}</td>
        <td class="t4"><span class="tag grey">${PACK_LABEL[p.pack]}</span></td>
        <td class="t2"><span class="tag ${p.mode === "ratio" ? "" : "warn"}">${MODE_LABEL[p.mode]}</span></td>
        <td class="r num t6" data-l="用到的货号">${p.styleCount ? fmtInt(p.styleCount) : "—"}</td></tr>`).join("")}</tbody></table></div></div></section>`;
}

function pkEditorHtml() {
  const seg = (i, key, opts) => `<span class="seg">${opts.map(([v, t]) =>
    `<button type="button" class="${pkDraft[i][key] === v ? "on" : ""}" onclick="A.pkSet(${i},'${key}','${v}')">${t}</button>`).join("")}</span>`;
  return `${pkDraft.map((p, i) => `<div class="pk-edit-row">
      <input class="in" value="${esc(p.name)}" placeholder="名称，比如 意大利胶袋正配AB" oninput="A.pkName(${i},this.value)">
      <input class="in" value="${esc(p.code)}" placeholder="代码" oninput="A.pkCode(${i},this.value)">
      <div class="pk-opts">${seg(i, "pack", Object.entries(PACK_LABEL))}${seg(i, "mode", Object.entries(MODE_LABEL))}
        <span style="margin-left:auto;display:flex">
          <button type="button" class="icon-btn" aria-label="上移" onclick="A.pkMove(${i},-1)" ${i === 0 ? "disabled" : ""}>${icon("up")}</button>
          <button type="button" class="icon-btn" aria-label="下移" onclick="A.pkMove(${i},1)" ${i === pkDraft.length - 1 ? "disabled" : ""}>${icon("down")}</button>
          <button type="button" class="icon-btn danger" aria-label="删除" onclick="A.pkRemove(${i})">${icon("trash")}</button></span></div>
    </div>`).join("")}
    <button type="button" class="btn ghost block" style="margin-top:12px" onclick="A.pkAdd()">＋ 加一种分数</button>`;
}

function pkRedraw() {
  modalState.html = pkEditorHtml();
  renderModal();
}

Object.assign(A, {
  async editPackings() {
    // 先拿最新的：别人刚加的分数不能因为这边的旧列表被删掉
    try { state.packings = (await api("GET", "/packings")).packings; render(); } catch (e) { return toast(e.error || "没拿到包装管理"); }
    const cur = state.packings;
    pkDraft = cur.map((p) => ({ id: p.id, name: p.name, code: p.code, pack: p.pack, mode: p.mode }));
    modal({
      title: "修改包装管理", wide: true, html: pkEditorHtml(), okText: "保存",
      onOk: () => {
        if (pkDraft.some((p) => !p.name.trim())) { toast("每种分数都要有名称"); return false; }
        const save = () => act(() => api("PUT", "/packings", { packings: pkDraft, from: cur.map((p) => p.id) }), "包装管理已保存");
        // 删掉、或者改了包装 / 配比的分数有货号在用：数量会删掉或跟着变，先确认
        const inUse = cur.filter((p) => p.styleCount > 0);
        const gone = inUse.filter((p) => !pkDraft.some((x) => x.id === p.id));
        const changed = inUse.filter((p) => pkDraft.some((x) => x.id === p.id && (x.pack !== p.pack || x.mode !== p.mode)));
        if (!gone.length && !changed.length) return save();
        const lines = [
          gone.length ? `删掉 ${gone.map((p) => p.name).join("、")}：用到它们的货号里填过的数量会一起删掉。` : "",
          changed.length ? `改了 ${changed.map((p) => p.name).join("、")} 的包装或配比：用到它的货号件数会跟着变，正配和非正配之间改，原来填的数要重新填。` : "",
        ].filter(Boolean);
        setTimeout(() => modal({
          title: "这些分数有货号在用", body: lines.join("\n"), danger: true, okText: "确定保存", onOk: save,
        }), 0);
        return undefined;
      },
    });
  },
  pkName(i, v) { pkDraft[i].name = v; },
  pkCode(i, v) { pkDraft[i].code = v; },
  pkSet(i, key, v) { pkDraft[i][key] = v; pkRedraw(); },
  pkMove(i, d) {
    const j = i + d;
    if (j < 0 || j >= pkDraft.length) return;
    [pkDraft[i], pkDraft[j]] = [pkDraft[j], pkDraft[i]];
    pkRedraw();
  },
  pkRemove(i) {
    if (pkDraft.length <= 1) return toast("至少要有一种分数");
    pkDraft.splice(i, 1);
    pkRedraw();
  },
  pkAdd() { pkDraft.push({ name: "", code: "", pack: "bag", mode: "free" }); pkRedraw(); },
});
