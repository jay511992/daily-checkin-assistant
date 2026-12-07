# 轻享站签到 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox tracking.

**Goal:** 在多站每日签到助手中完整接入轻享站每日签到。

**Architecture:** 新增站点桥接，复用现有队列、协议账号、刷新会话和弹窗结构，按真实轻享 API 字段处理今日签到。

**Tech Stack:** JavaScript ESM、Chrome/Edge MV3、Node.js 内置测试、PowerShell 打包。

**Spec:** `docs/superpowers/specs/2026-12-07-qingxiang-checkin-design.md`

## Global Constraints

- 站点 `https://gogo.aiqingxiang.xyz`，标识 `qingxiang`，默认北京时间 `08:05`。
- 保留现有六站行为、账号历史及用户现有 `package-lock.json`。
- 仅新增本站 host permission；无第三方运行依赖；版本 `1.17.0`。

## Review Focus

- `today_reward` 在未签到时只是预告，不能提前记为已到账。
- 缺失或非布尔状态不允许 POST；POST 冲突只读复查。
- 登录切换、取消、过期任务和来源不符的消息不能写入当前结果。
- 新默认开启项加入后，原有测试需显式关闭新站或标记已完成，保持原场景含义。
- 打包产物包含桥接与最新权限，实际弹窗能保存时间并显示跨日记录。

### Task 1: 调度与协议账号

**Files:** `core.js`、`protocol-checkin.js`、`protocol-session.js`、`protocol-session-sync.js`；`tests/qingxiang-core.test.js`、`tests/qingxiang-protocol.test.js` 及受影响测试夹具。

- [x] 新增并运行失败测试：默认设置、顺序及每日去重；先 GET 后 POST、暂停与异常、冲突复查、本人身份、余额刷新、登录续期。
- [x] 新增 `QINGXIANG_SITE`、`qingxiangEnabled`、`qingxiangTime`，在协议与会话映射加入站点；余额读取采用本人资料。
- [x] 运行对应测试，确认通过。

### Task 2: 任务页、后台与弹窗

**Files:** 新建 `qingxiang-bridge.js`；修改 `background.js`、`popup.js`、`popup.html`、`manifest.json`；添加桥接、后台、弹窗测试并更新账号捕获测试。

- [x] 新增失败测试：本站顶层桥接、当前任务来源与期限、登录后继续、重复提交限制、多账号执行和独立结果。
- [x] 接入单账号任务全生命周期、队列、定时与恢复；多账号沿用现有运行及续期路径。
- [x] 添加站点行、账号与余额操作、时间和开关；结果展示区分今日与上次。
- [x] 运行对应测试，检查真实浏览器中的新增行和设置操作。

### Task 3: 交付与验证

**Files:** `README.md`、`package.json`、受影响的既有测试；忽略目录下保存进度、日志及 smoke 证据。

- [x] 同步版本、七站说明、登录与轻享实机验收步骤。
- [x] 执行完整 `npm test`，修复受新增站点影响的旧场景夹具。最终231/231通过。
- [x] 执行 `npm run package`，检查 ZIP 及解压目录的版本、导入与清单引用，并对产物运行定向 smoke。1.17.0产物检查通过。
- [x] 审查完整差异，交付路径、已验证行为及真实账号待验项。
- [x] 在原 Edge 安装位置重载 1.17.0，确认扩展 ID、既有账号与记录保留；核对轻享站今日已签到、奖励与余额均与网站一致。首次领取、多账号和过期续期仍待实机验收。
