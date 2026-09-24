# ERP 系统设计文档

- 日期：2026-09-24
- 域名：erp.glorytianjin.com
- 公司：天津锦利国际贸易有限公司
- 仓库：GitHub `erp-system`（私有）

## 1. 目标

把《FW2728-EXTRA ORDER订单 - 裁剪单&订单表&唛头.xlsx》这套 Excel 的工作搬进系统：
人只录入必须录入的数据，其余（箱数、每色每码件数、订料/用料/金额、决算、面料表/订单表/唛头表）全部自动算出，
经管理员审核通过后锁定，再导出 Excel 发给工厂。

**验收标准：** 导入 FW2728 后，系统算出的每一个数（总表右半边、物料各列、决算、三张表每一格）
都跟 Excel 里的计算结果一致。

## 2. 范围

做：

- 登录（手机号 + 密码，跟报销/跟单/计件同一套做法）、员工管理（管理员加人、改手机号、重置密码、停用）
- 合同（含分数方案）→ 货号（款式、色组配比、分数数量、加裁、物料清单）→ 成本决算
- 制单 → 提交审核 → 通过（锁定）/ 驳回 / 撤回
- 三张表网页预览；导出 Excel：单个货号三张表、整个合同（总表 + 各货号三张表）
- 导入老 Excel（物料明细总表 + 嵌入图片）
- 站内通知 + 系统推送、操作记录
- PWA（手机装主屏）、手机/电脑通用
- 部署到现有服务器，每次部署前备份 + 每天自动备份

不做：

- 导出文件里的 logo 图片（导出后人工加）
- 按供应商汇总的订料单、网页打印/PDF（以后需要再加）
- 采购、入库、财务等 Excel 里没有的模块

## 3. 账号与权限

| 姓名 | 角色 |
|---|---|
| 周彦民 | 管理员 |
| 吴佳霖 | 管理员 |
| 刘国栋 | 操作员 |
| 李婧 | 操作员 |

- 首次启动、账号表为空时：按 `.env` 里的 `SEED_USERS`（姓名:角色）去跟单系统的库（`GENDAN_DB`）按姓名查手机号和密码哈希，
  原样搬过来，大家用现有的手机号 + 密码登录。查不到的人跳过并打日志，由管理员在「员工管理」里补。
  手机号、姓名不写进代码仓库（跟计件系统 `daka_seed.json` 不开源同一个考虑）。
- 搬完之后 ERP 自己管理账号，跟单系统改密码不影响这边。
- 登录态不过期，只有主动退出、账号被停用/删除才需要重新登录（跟另外三个系统一致）。

| 能做什么 | 操作员 | 管理员 |
|---|:-:|:-:|
| 建合同、建货号、录入、改草稿、复制货号、导入 Excel | ✓ | ✓ |
| 提交审核；撤回自己还在待审核的提交 | ✓ | ✓ |
| 看三张表预览、看成本 | ✓ | ✓ |
| 导出 Excel（仅已通过的货号） | ✓ | ✓ |
| 通过 / 驳回 / 撤回审核（已通过 → 草稿） | – | ✓ |
| 员工管理 | – | ✓ |
| 删除货号 / 合同 | 仅草稿 | ✓ |

## 4. 业务流程

```
合同（FW2728）
 └─ 货号（FA10130）  草稿 ──提交──▶ 待审核 ──通过──▶ 已通过（锁定，可导出）
                       ▲             │驳回（必填原因）      │
                       ├─────────────┘                      │
                       ├── 提交人撤回提交 ◀── 待审核          │
                       └────────────────── 撤回审核（管理员）─┘
```

- 驳回后状态回到草稿，货号页顶部显示驳回原因，直到下次提交时清掉。
- 待审核、已通过的货号不能修改；要改先回到草稿。
- 合同的分数方案只有在该合同下没有待审核/已通过的货号时才能改（否则会悄悄改掉已审核的数量）。
- 保存时带版本号，两个人同时改同一个货号，后保存的人会被提示「数据已被别人修改，请刷新」。
- 通知：提交 → 通知所有管理员；通过/驳回/撤回审核 → 通知提交人。站内铃铛 + 系统推送。
- 操作记录：每个货号记录创建、保存、提交、撤回、通过、驳回、撤回审核、复制、导入，谁、什么时候。

## 5. 数据模型（SQLite，`DATA_DIR/erp.db`）

```
users              id, name, phone(唯一), password_hash, role(admin|operator), active, created_at, updated_at
contracts          id, contract_no(唯一), customer, salesperson, remark, created_by, created_at, updated_at
packings           id, contract_id, seq, name, code, pack(bag|box), mode(ratio|free)
                   —— 分数方案。ratio=正配（填目标件数），free=非正配（按色按码填件数）
styles             id, contract_id, seq, category, art_no, model_no, model_name, fabric_desc, factory,
                   pattern_maker, composition, sizes(JSON 数组), photo_id,
                   status(draft|pending|approved), reject_reason, submitted_by, submitted_at,
                   reviewed_by, reviewed_at, version, created_by, created_at, updated_at
style_colors       style_id, idx(1..4), name, ratio(JSON {尺码: 件数}), extra_cut
style_packings     style_id, packing_id, target(正配目标件数), qty(JSON {色组idx: {尺码: 件数}}，非正配用)
materials          id, style_id, seq, kind(fabric|sewing|packing|print|labor), purchase_no, label, part,
                   supplier, name, unit, width, gsm, net_use, loss_rate, confirm_use(空=按默认算),
                   basis(color|all|bag|box), in_bag_cost, in_box_cost, by_size, photo_id
material_lines     material_id, color_idx(basis=color 时是色组号，否则为空), color, shade, price,
                   bolts, picked(空=按类别取默认), extra_fee
files              id, kind, mime, size, created_by, created_at      —— 图片存 DATA_DIR/files/<id>.<后缀>
notifications      id, user_id, style_id, text, created_at, read_at
push_subscriptions user_id, endpoint, keys, created_at
oplog              id, contract_id, style_id, user_id, user_name, action, detail, created_at
settings           key, value
```

说明：

- **一个物料只录一次**：Excel 里同一块面料按 4 个色组抄 4 行；系统里 `materials` 存共用信息，
  `material_lines` 存每个色组不一样的（颜色、色系、单价、实发匹数、领料数、附加费用）。
  某色组没有这行物料就不建那条 line。
- `label` 是 Excel 的「面料色系/面料类别/物料品类」列：辅料是品类（主标、纽扣…），面料按色组不同（中/浅）存在 line 的 `shade`。
  导出时优先用 `shade`，没有就用 `label`。
- 尺码固定为 Excel 总表的 27 个，顺序不变：`3 4 5 6/7 8/9 10 12 14 42\S 44\M 46\L 48\XL 50\2XL 52\3XL XS/S M/L XXS XS S M L XL XXL S+ M+ L+ XL+`。
  每个货号勾选用哪几个。色组最多 4 个（跟 Excel 格式对齐）。
- 新建合同时自动带 6 种分数：意大利胶袋正配AB（bag, ratio）、意大利胶袋非正配PB（bag, free）、希腊胶袋非正配PB（bag, free）、
  意大利纸盒正配AS（box, ratio）、意大利纸盒非正配PS（box, free）、希腊纸盒非正配PS（box, free）；可增删改。

## 6. 计算规则（`shared/calc/`，前后端共用同一份代码）

括号里是 FA10130 的数字。

### 6.1 数量

- 每箱件数 `perBox` = 所有色组配比之和（18）
- 正配分数：箱数 = ⌈目标 ÷ perBox⌉（3000 → 167）；每色每码 = 配比 × 箱数
- 非正配分数：每色每码手填；箱数 = ⌈合计 ÷ perBox⌉
- 胶袋总数（每色每码）= 所有 pack=bag 分数之和；纸盒同理；裁剪总数 = 胶袋 + 纸盒（4014）
- 总箱数 = 胶袋各分数箱数 + 纸盒各分数箱数（223）
- 订单数：色组 = 该色裁剪总数（1784 / 2230）；全部 = Σ色组（4014）；纸盒 = 纸盒总数（1008）；胶袋 = 全部 − 纸盒（3006）
- 出运数：色组 = 订单数 + 加裁（1800 / 2250）；全部 = Σ（4050）；纸盒 = 纸盒订单数（1008）；胶袋 = 全部 − 纸盒（3042）
- 尺码标订货（`by_size` 的物料）：每码 = 该色组该码裁剪数 × 订料单耗

### 6.2 物料（每条 line 一行）

- 订单数 / 出运数：按物料 `basis` 取 6.1 里对应的色组 / 全部 / 胶袋 / 纸盒
- 订料单耗：面料 = 净单耗(米) × 门幅 × 克重 ÷ 1000 × (1 + 损耗率)；其他 = 净单耗 × (1 + 损耗率)
- 损耗率默认：面料 3%、车缝辅料 10%、包装辅料 / 印绣花 / 工费 0%
- 确认单耗：填了用填的；没填时面料 = 订料单耗，车缝辅料 = 净单耗 × 1.1，其余 = 净单耗
- 成本核算 = 确认单耗 × 单价
- 订料数 = 订料单耗 × 订单数；用料数 = 确认单耗 × 出运数
- 领料数：填了用填的；没填按 Excel 惯例取默认：面料、车缝辅料 = 订料数，包装、印花 = 用料数，工费没有领料（界面灰字显示默认值）
- 订料金额 = 订料数 × 单价；领料金额 = 领料数 × 单价 + 附加费用；余欠料 = 领料数 − 用料数
- 面料表的有效门幅 = 门幅 − 0.05

### 6.3 决算（每件）

- 面料成本 = Σ面料领料金额 ÷ 全部出运数（25.5367）
- 车缝辅料成本 = Σ车缝辅料领料金额 ÷ 全部出运数（1.2264）
- 胶袋决算 = Σ(包装辅料/印绣花/工费 中 `in_bag_cost` 的成本核算)（13.89）+ 面料成本 + 车缝辅料成本 = 40.6531
- 纸盒决算 = Σ(同上 `in_box_cost`)（16.08）+ 面料成本 + 车缝辅料成本 = 42.8431
- 面料领料数没填（按订料数估）时，决算标「预估」

## 7. 三张表与导出

`server/sheets/` 把计算结果排成「表格模型」（单元格、合并格、字号、边框、列宽），同一个模型：

- 网页预览时渲染成 HTML 表格；
- 导出时由 `server/exporters/` 写成 xlsx（exceljs）。

格式照 FW2728 原样（公司抬头「天 津 锦 利 国 际 贸 易 有 限 公 司」、标题、合并格、边框），填的是算好的数值，不带公式。

- **面料表**：合同号、制作工厂、货号、业务员、类别、款式；各色组面料（部位、色组、物料、颜色、有效门幅、克重、公司单耗、确认单耗、单位）；印绣花明细
- **订单表**：正配装箱配比、裁剪总数与总箱数、胶袋总数与箱数、纸盒总数与箱数、每个分数一块（分数（1）…（n），各自箱数）
- **唛头表**：货号、款式；主唛（C/NO.、MADE IN P.R.C.、ART.NO.、FABRIC MATERIAL=成分）；箱贴配比表与 QTY；侧唛；说明三条；logo 位置留空
- **物料明细总表**（仅整合同导出）：按原 70 列、每个货号 100 行的布局写出，只写有数据的货号

导出范围：单个货号（三张表一个文件）；整个合同（总表 + 每个已通过货号三张表，未通过的不导出并在页面上提示）。
文件名：`FW2728-FA10130-三张表.xlsx`、`FW2728-合同.xlsx`。

## 8. 导入

1. 上传 xlsx（上限 50MB）→ 服务器流式读取「物料明细总表」，每 100 行一个货号，跳过货号为空的位置
2. 从第一个「面料表」抬头读合同号、业务员；从 `xl/cellimages.xml`（WPS 嵌入图片）取款式图和物料图
3. 返回预览：合同号、识别出的货号列表（货号、款式、色组、件数），以及读不懂的地方
4. 确认后建合同（合同号已存在则加到这个合同下，同货号已存在则跳过并提示）和货号，全部是草稿
5. 损耗率由订料单耗反算、确认单耗和领料数按原表数值写入，保证导入后算出来跟原表一致
6. 物料分组：面料按「同一色组区块里的第 k 行」、辅料按「4 行一组」对应到各色组；共用字段不一致时拆成两条物料

## 9. 界面

- 沿用三个系统的设计语言：iOS 分组列表、系统字体、大圆角、44px 触摸目标、深色模式、手机底部 Tab / 电脑（≥1024px）左侧边栏
- 主色青碧 `#0E7490`（深色模式提亮），新图标同风格（圆角方块 + 白色图形）
- 页面：
  - **合同**：列表（搜索合同号/货号）→ 合同详情（抬头信息、分数方案、货号卡片带状态、导入、导出整合同）
  - **货号**：顶部状态 + 5 步标签「款式 / 颜色与数量 / 物料 / 成本 / 三张表预览」，底部固定操作栏（保存、提交审核 / 通过、驳回 / 导出）
    - 颜色与数量：勾尺码 → 色组配比格子 → 分数卡片（正配填目标、非正配默认收起）→ 加裁 → 汇总（裁剪总数、总箱数、出运数）
    - 物料：按类别分组的卡片，点开编辑；每色组一行填颜色/单价/领料数；右侧实时显示订料数、金额
    - 成本：胶袋决算、纸盒决算拆解；订料/领料金额合计；余欠料
    - 复制货号、从别的货号复制物料
  - **审核**（管理员）：待审核列表（Tab 红点数字），点进去看三张表预览 + 成本，通过 / 驳回
  - **我的**：改密码、推送开关、退出；管理员有员工管理
- 录入时实时计算（浏览器用 `shared/calc`），保存时服务器用同一份代码再算一遍，以服务器为准

## 10. 代码结构

```
server/
  index.js                 启动：读配置 → 初始化库 → 挂中间件和路由 → 监听
  config.js                环境变量（PORT、DATA_DIR、GENDAN_DB、SEED_USERS、JWT_SECRET、VAPID_SUBJECT）
  db/
    connection.js          打开 SQLite（WAL、busy_timeout）
    schema.js              建表与迁移
    seed.js                首次启动从跟单系统搬账号；测试环境种测试账号
  middleware/
    auth.js                authRequired / adminRequired
    async-handler.js       async 路由的错误交给错误中间件
    error-handler.js       统一错误响应（业务错误 4xx，其余 500 + 日志）
  repositories/            只做数据库读写，一张表（或一组紧密相关的表）一个文件
    users.repo.js  contracts.repo.js  packings.repo.js  styles.repo.js  materials.repo.js
    files.repo.js  notifications.repo.js  oplog.repo.js  settings.repo.js
  services/                业务规则，调 repositories 和 shared/calc
    auth.service.js  users.service.js  contracts.service.js  styles.service.js
    review.service.js  notify.service.js  push.service.js  files.service.js
  sheets/                  计算结果 → 表格模型
    fabric-sheet.js  order-sheet.js  mark-sheet.js  master-sheet.js  grid.js
  exporters/
    xlsx-writer.js         表格模型 → exceljs 工作表
    style-export.js        单个货号三张表
    contract-export.js     整个合同
  importers/
    workbook-reader.js     流式读取 xlsx、取嵌入图片
    master-sheet-parser.js 总表 100 行一块 → 货号数据
    import.service.js      预览、提交导入
  routes/                  一类业务一个文件，只做参数校验、权限、调 service
    index.js  auth.routes.js  users.routes.js  contracts.routes.js  styles.routes.js
    review.routes.js  export.routes.js  import.routes.js  files.routes.js  notifications.routes.js
shared/
  sizes.js                 27 个尺码
  calc/
    quantities.js          配比 → 箱数 → 每色每码 → 订单数/出运数
    materials.js           单耗、订料、用料、金额、余欠
    costing.js             决算
    index.js               computeStyle(style) 一次算全
public/
  index.html  styles.css  manifest.webmanifest  sw.js  app-icon.svg  icon-*.png
  js/                      一个功能一个文件（写法同计件系统：LOADERS / vXxx() / Object.assign(A, …)）
    util.js brand.js state.js api.js ui.js router.js shell.js
    auth.js contracts.js contract-detail.js packing-plan.js
    style-editor.js style-basic.js style-quantity.js style-materials.js style-cost.js style-sheets.js
    review.js import.js users.js mine.js notifs.js photos.js viewer.js pwa.js boot.js
test/
  calc.test.js             用 FW2728 逐格核对
  import.test.js           导入后货号数据正确
  export.test.js           导出文件读回来跟原表三张表一致
  api.test.js              登录、权限、审核流转、锁定、员工管理
  fixtures/                从 FW2728 抽出的最小测试文件（只保留总表和第一组三张表，不含图片）
scripts/
  deploy.sh                备份 → 更新 → 装依赖 → 重启 → 健康检查，失败自动回滚
  backup.sh                每日备份（库 VACUUM INTO + 图片目录，gzip，保留 14 天）
  make_icons.py            生成 PWA 图标
deploy/
  erp.service  erp-backup.service  erp-backup.timer  Caddyfile.erp
docs/
  后端结构.md  前端结构.md
```

分层约定：

- routes 不写业务逻辑、不直接写 SQL；services 不碰 `req/res`；repositories 不做权限判断；`shared/calc` 是纯函数，不碰库和网络。
- 只有一个业务用的小函数放在那个文件里；两个以上用才提到公共文件。
- 注释写「为什么」，简短；文件开头一段说明这个文件管什么。

依赖：`express`、`bcryptjs`、`jsonwebtoken`、`multer`、`exceljs`、`web-push`、`jszip`（读嵌入图片）。Node ≥ 22（用内置 `node:sqlite`）。

## 11. 错误处理

- 业务错误（没权限、状态不对、版本冲突、校验失败）返回 4xx + 中文 `error`，前端 toast 显示
- 版本冲突返回 409，前端提示刷新
- 导入读不懂的块不中断，汇总到预览里给人看
- 未预期错误返回 500「服务器出错了，请稍后再试」，详细信息只进服务器日志

## 12. 测试

- `npm test` 跑 `node --test`
- 计算核对：FW2728 两个货号，逐项比对总表右半边第 2–60 行、物料 W/X/Z/AA/AB/AC/AD/AF/AH/AI、决算 AB/AJ/AK/Q、
  面料表/订单表/唛头表每一格（数值误差 < 1e-6）
- 接口：登录（对/错密码、停用账号）、操作员不能审核/管理员工、草稿才能改、待审核/已通过锁定、版本冲突、驳回必填原因
- 导出：导出后用 exceljs 读回，跟原 Excel 对应表的值一致
- 界面：浏览器在手机尺寸和电脑尺寸各走一遍：登录 → 导入 FW2728 → 改配比看联动 → 提交 → 管理员通过 → 导出

## 13. 部署

- 服务器 `47.93.126.97`（ssh 别名 `daka-prod`），代码放 `/root/erp-system`，数据放 `/var/lib/erp`，端口 3003
- systemd `erp.service`（写法同 baoxiao.service）；`erp-backup.timer` 每天 03:30 跑 `scripts/backup.sh`
- Caddy 追加 `erp.glorytianjin.com { encode gzip; request_body { max_size 60MB }; reverse_proxy localhost:3003 }`，自动 HTTPS
- 服务器连不上 GitHub，用 git bundle 传代码（同其他系统）
- `.env`：`PORT=3003`、`DATA_DIR=/var/lib/erp`、`GENDAN_DB=/var/lib/daka/daka.db`、`SEED_USERS=周彦民:admin,吴佳霖:admin,刘国栋:operator,李婧:operator`
