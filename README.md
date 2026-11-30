# ERP（erp.glorytianjin.com）

天津锦利国际贸易有限公司的合同 / 货号录入系统，用来替代《裁剪单 & 订单表 & 唛头》那套 Excel。
人只录必须录的（款式、尺码、色组配比、目标件数、物料单耗和单价），箱数、每色每码件数、订料/用料/金额、决算、
面料表 / 订单表 / 唛头表全部自动算出，随时导出 Excel 发给工厂。计算跟原表 FW2728 逐格核对过。

手机、电脑通用，可以装到手机主屏（PWA），写法跟跟单、计件、报销系统一致。

## 功能

- **登录**：手机号 + 密码。第一次启动时从跟单系统的库把账号原样搬过来（大家用原来的密码），之后本系统自己管理。
- **合同**：合同号、客户、业务员；分数方案（意大利胶袋正配AB 等，新建合同自带 6 种）；导出整个合同（总表 + 各货号三张表 + 采购合同）。
- **货号**：5 步录入，停 1.5 秒自动保存，浏览器本机再留一份备份；两个人同时改，后保存的会被提示刷新，不会互相覆盖。
  1. 款式　2. 颜色与数量（尺码、色组配比、勾用哪几种分数、件数、加裁）　3. 物料　4. 领料与成本（领料数、胶袋 / 纸盒决算）　5. 三张表预览与导出
  - 成分、颜色、物料名称、单位、供应商等录过的值都能下拉挑，也能直接打新的。
  - 码型和尺码谁都能加、删（「管理码型」）；色组最多 12 个。
  - 物料照面料表的顺序录：部位 → 物料 → 各色组颜色 → 门幅克重 → 单耗（可以以后再填），单耗下面直接显示每色订料数。
- **采购合同**：在合同里勾物料行（可以跨货号），生成面料 / 辅料采购订单；交期要求之前都从物料自动来，条款新建时带上一张的。
  可以单独导出，整合同导出也带上。
- **首页「接着录」**：最近改过的货号，谁改的、什么时候。
- **导入老 Excel**：读「物料明细总表」，先预览（合同号、货号、提示），确认后建合同和货号；已有的货号跳过；
  老表里的采购合同号建成采购合同。导入弹窗里能下载导入模板（同一个格式，所有列露出来）。
- **员工管理**（管理员）：加人、改手机号 / 姓名 / 角色、重置密码、停用。
- 不存图片：款式图、标签图导出后员工手动加到 Excel 里。

| 能做什么 | 操作员 | 管理员 |
|---|:-:|:-:|
| 建合同 / 货号、录入、复制、导入、导出、改分数方案、删货号、采购合同、改码型 | ✓ | ✓ |
| 删合同 | 仅空合同 | ✓ |
| 员工管理 | – | ✓ |

## 本地开发

```bash
npm install
npm run dev     # http://localhost:3003，数据在 data/
npm test        # 接口测试 + 计算与原表逐格核对（临时目录，不碰 data/）
```

本地没有跟单系统的库，先加一个账号再登录：

```bash
node scripts/dev/add-user.js 测试管理员 13800000001 test1234 admin
```

改图标：`python3 scripts/make_icons.py`（需要 Pillow）。**改了前端要把 `public/sw.js` 里的 `CACHE` 版本号 +1**，手机才会拿到新代码。

代码怎么找：[后端结构](docs/后端结构.md)、[前端结构](docs/前端结构.md)。

## 部署（daka-prod，跟跟单 / 计件 / 报销同一台）

首次：

1. 代码放 `/root/erp-system`（服务器连不上 GitHub，用 git bundle 传），`npm install --omit=dev`
2. `cp .env.example .env` 并填好。`SEED_USERS` 写要搬的人（`姓名:admin,姓名:operator`），
   `GENDAN_DB=/var/lib/daka/daka.db`（跟单系统正在用的库）。账号搬完这两行可以删。
3. `cp deploy/erp.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now erp`
4. 把 `deploy/Caddyfile.erp` 追加到 `/etc/caddy/Caddyfile`，`caddy validate --config /etc/caddy/Caddyfile` 后 `systemctl reload caddy`

以后更新（本机）：

```bash
git bundle create /tmp/erp.bundle <服务器当前commit>..main && scp /tmp/erp.bundle daka-prod:/tmp/
```

然后在服务器上 `cd /root/erp-system && ./scripts/deploy.sh /tmp/erp.bundle`：先备份库，服务起不来自动回滚代码。

## 数据

- `DATA_DIR/erp.db`（生产 `/var/lib/erp`）：账号、合同、货号、物料、操作记录（SQLite）
- `DATA_DIR/.jwt_secret_erp`：登录令牌密钥，第一次启动自动生成
- 备份：每次部署前自动备份一份到 `/root/backups/erp-*.db.gz`，留 14 天；手动备份跑 `scripts/backup.sh`
