# AI福利站签到 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox tracking.

**Goal:** 完整接入 AI福利站的签到、定时、多账号、登录续期和人民币余额。

**Architecture:** 新增本站桥接与协议适配，沿用现有队列、账号与弹窗结构。以服务端确认的 `checked_in` 和 `reward` 为准。

**Tech Stack:** JavaScript ESM、Edge MV3、Node.js 内置测试、PowerShell 打包。

**Spec:** `docs/superpowers/specs/2026-12-07-apifuli-checkin-design.md`

## Global Constraints

- `apifuli`，`https://apifuli.com/checkin`，“AI福利站”，默认北京时间 `08:05`。
- 奖励和余额使用人民币，最多 8 位小数；不改变原站点金额单位。
- 仅新增本站 host permission，无运行依赖，版本 `1.18.0`。

## Review Focus

- 未签到的 `reward` 是预告；异常状态、暂停及取消不 POST。
- 提交后只读复查；冲突不重试 POST；余额失败保留已确认签到。
- 登录切换、身份不符、来源或运行期限不符不能写入成功结果。
- 旧测试显式关闭或标记新站完成，保留原场景含义。
- 单账号和账号行都使用人民币单位，跨日记录与设置保存正常。

### Task 1: 协议与调度

**Files:** `core.js`、`protocol-checkin.js`、`protocol-session.js`、`protocol-session-sync.js`；`tests/apifuli-core.test.js`、`tests/apifuli-protocol.test.js`。

- [x] 编写并运行失败测试：定时与队列、本人身份、真实 API 状态、奖励确认、冲突、失败分类、续期。
- [x] 新增常量与设置、协议与会话映射，实现独立协议适配及人民币结果文案。
- [x] 运行定向测试并修复。

### Task 2: 任务页、后台与弹窗

**Files:** `apifuli-bridge.js`、`background.js`、`popup.js`、`popup.html`、`manifest.json`；桥接、后台、弹窗和受影响测试。

- [x] 编写并运行失败测试：会话捕获、登录后继续、提交限制、来源与取消、多账号、人民币与跨日显示。
- [x] 接入任务全生命周期、定时与恢复、账号操作、余额与设置；同步版本。
- [x] 运行定向测试，检查实际弹窗渲染及时间设置交互。

### Task 3: 交付

**Files:** `README.md`、`package.json`。

- [x] 同步八站文档和真实环境验收清单。
- [x] 执行完整 `npm test`，修复受新增站点影响的原测试夹具。
- [x] 执行 `npm run package` 并对有效安装目录与 ZIP 进行 smoke。
- [x] 审查完整差异，记录已验证与未验证行为并交付安装路径。

验证结果：完整回归 265/265 通过；从 1.18.0 ZIP 解压的安装目录通过清单资源、协议签到、桥接与后台集成、关页及同日去重 smoke。实际弹窗文件在浏览器使用模拟账号验证布局、人民币小数、时间保存与重开。用户随后要求更新并重新加载：已覆盖原 Edge 安装目录并完成同样的 smoke，原 ID 下重载 1.18.0 后，真实弹窗确认 AI福利站今日已签到及人民币奖励、余额；原账号和历史仍可读取。首次领取、多账号切换和过期续期的后续验收见 README 中“AI福利站实机验收”。
