# 单账号签到与自动名称 Implementation Plan

> **For agentic workers:** 使用 executing-plans 在当前授权工作区连续完成，不提交 Git。

**Goal:** 核查现有站点，为每个已保存账号增加独立签到按钮和自动网站账号名称。

**Architecture:** 复用 background.js 的全局串行任务与账号会话队列；新增只读身份查询，弹窗打开时补全名称。每个账号按钮仅传账号 ID。

**Tech Stack:** Edge Manifest V3、原生 JavaScript/CSS、Node test。

**Spec:** docs/superpowers/specs/2026-12-07-account-actions-design.md

## Global Constraints

- 保留当前未提交改动与已安装账号；更新原安装目录并重载。
- 真实凭据仅留在浏览器和扩展中；真实接口诊断输出仅保留必要字段。
- FreeGG 明确表示刷新余额，不伪报签到。

## Review Focus

- 单账号操作不得推进遗留全站队列或使用别人的账号。
- 当日完成与重复点击不能产生第二次签到提交。
- 自动名称读取不能覆盖用户备注、历史结果或较新凭据。
- 网站不返回用户名、改用邮箱以及资料响应身份不匹配。
- 自动读取期间取消、删除账号或登录续期。

## Tasks

- [x] 1. 先为账号定向运行、同日跳过、任务互斥、取消编写失败测试；在 background.js 增加 RUN_ACCOUNT_NOW 消息，复用 startProtocolAccount；运行定向后台测试。
- [x] 2. 先为用户名/邮箱回退、可选备注、旧账号补全、身份不匹配及续期/删除写失败测试；protocol-checkin.js 新增 readProtocolAccountIdentity，background.js 实现 REFRESH_ACCOUNT_NAMES 与身份持久化；运行协议及后台测试。
- [x] 3. 先写 popup 行操作和自动名称请求的失败测试；更新 popup.js、popup.html、popup.css；检查真实界面与交互。
- [x] 4. 对八站逐项记录实时状态，解决实际发现的适配缺陷；更新 README、版本，完整测试、打包 smoke、原目录安装 smoke，重载 Edge 后实测。

交付：1.19.0 已安装并重载；280 项测试通过。真实弹窗已验证自动账号名称，独立 FreeGG 余额刷新通过。星驰登录失效时，可重新登录并更新原记录；次日定时与未签到账号独立首次领取的实机验收留在 README 对应清单。

验证命令：node --test tests/protocol-checkin.test.js tests/protocol-accounts-background.test.js tests/protocol-account-popup.test.js；完整验证 npm test；发布 npm run package。
