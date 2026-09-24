"use strict";
// 合同的分数方案编辑：增删改、排顺序、选胶袋/纸盒、正配/非正配。在弹窗里改草稿，点保存才提交。

let pkDraft = null;

function pkEditorHtml() {
  const seg = (i, key, opts) => `<span class="seg">${opts.map(([v, t]) =>
    `<button type="button" class="${pkDraft[i][key] === v ? "on" : ""}" onclick="A.pkSet(${i},'${key}','${v}')">${t}</button>`).join("")}</span>`;
  return `${pkDraft.map((p, i) => `<div class="pk-edit-row">
      <input class="in" value="${esc(p.name)}" placeholder="名称，比如 意大利胶袋正配AB" oninput="A.pkName(${i},this.value)">
      <input class="in" value="${esc(p.code)}" placeholder="代码" oninput="A.pkCode(${i},this.value)">
      <div class="pk-opts">${seg(i, "pack", [["bag", "胶袋"], ["box", "纸盒"]])}${seg(i, "mode", [["ratio", "正配"], ["free", "非正配"]])}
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
  editPackings() {
    const d = state.contract;
    pkDraft = d.packings.map((p) => ({ id: p.id, name: p.name, code: p.code, pack: p.pack, mode: p.mode }));
    modal({
      title: "修改分数方案", wide: true, html: pkEditorHtml(), okText: "保存",
      onOk: () => {
        const names = pkDraft.map((p) => p.name.trim());
        if (names.some((n) => !n)) { toast("每种分数都要有名称"); return false; }
        const removed = d.packings.filter((p) => !pkDraft.some((x) => x.id === p.id));
        const save = () => act(() => api("PUT", `/contracts/${d.contract.id}/packings`, { packings: pkDraft }), "分数方案已保存");
        if (!removed.length) return save();
        // 删掉的分数，各货号里填过的数量会一起没了，先确认
        setTimeout(() => modal({
          title: `删掉 ${removed.map((p) => p.name).join("、")}？`,
          body: "各货号在这些分数里填过的数量会一起删掉。", danger: true, okText: "删掉并保存", onOk: save,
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
