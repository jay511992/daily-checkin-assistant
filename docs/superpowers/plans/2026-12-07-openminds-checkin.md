# OpenMinds 接入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 OpenMinds 每日领取接入助手，正确确认“明天再来”，支持定时、多账号和余额。

**Architecture:** 独立解析 `/claim/api/status`，复用协议账号、会话和串行调度；未保存账号时使用顶层桥接任务。

**Tech Stack:** Manifest V3、原生 JavaScript、Node.js test、PowerShell 打包。

**Spec:** `docs/superpowers/specs/2026-12-07-openminds-checkin-design.md`

## Global Constraints

- 保留既有入口、账号、设置和各站协议；无新增依赖。
- OpenMinds 仅使用 `https://openminds.one/*`，默认北京时间 `08:05`，排在 AI福利站之后。
- 今日确认只来自服务器；已领取、余额已满、暂停、异常均不重复提交。
- 版本 `1.20.0`；奖励、余额使用美元。

## Review Focus

- 已领取但缺少金额：确认今日完成，不显示旧金额。
- 余额高于目标且未领取：显示余额已满，不误报签到成功。
- POST 返回成功但复查未确认：保留结果未确认，不显示预告奖励。
- 登录切换、过期、人工验证和取消：不以其他账号继续领取。
- 新站默认开启不改变旧测试和已完成站点的队列语义。

## Task 1: 完成 OpenMinds 站点适配

**Files:** `core.js`、`protocol-checkin.js`、`protocol-session.js`、`protocol-session-sync.js`、`openminds-bridge.js`、`background.js`、`popup.js`、`popup.html`、`manifest.json`、`package.json`、`README.md` 与对应测试。

**Interfaces:** 沿用 `runProtocolCheckin(site, token, fetchImpl, options)`、账号消息及弹窗控件；新增 `OPENMINDS_TASK_CONTEXT` 和 `OPENMINDS_TASK_RESULT`。

- [x] 写入针对真实字段、去重、余额已满、异常、冲突、身份和取消的协议测试；添加调度、桥接、后台及弹窗验收。
- [x] 运行新测试，确认由于未适配 OpenMinds 而失败。
- [x] 接入协议、顶层桥接、账号会话、队列、定时和弹窗，并更新清单版本。
- [x] 运行完整 `npm test`，修正既有测试中模拟其他站已完成的夹具。
- [x] 使用 `npm run package` 生成 ZIP，验证包内清单、模块和弹窗运行路径，并检查实际渲染。
- [x] 在可用的真实浏览器验证当前已领取状态，更新 README 的已验证、未验证及实机验收清单。

完整回归为 306/306。真实 Edge 已重载 1.20.0 并确认当天已领取及 08:05 设置；安装弹窗文件另以模拟状态完成浏览器视觉检查。验收结果及首次领取、跨日定时、多账号和续期的后续实机清单见 README 中“OpenMinds 实机验收”。
