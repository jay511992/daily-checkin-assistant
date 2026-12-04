# FreeGG 从当前登录添加账号 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans within the existing worktree. User instruction overrides behavior-test execution and browser operation.

**Goal:** FreeGG 登录后直接添加，多账号长期读取各自余额，无需手填令牌。

**Architecture:** 用户点击添加后，以一次性 MAIN world 脚本使用 FreeGG 原生授权及验证组件。后台验证、独立保存账号及余额，复用未完成的授权。弹窗仅发送站点和名称。

**Tech Stack:** MV3、Chrome scripting API、原生 JavaScript、FreeGG 当前公开的 Rspack/React 模块。

**Spec:** `docs/superpowers/specs/2026-12-04-freegg-login-account-design.md`

## Global Constraints

- 现有 feature/protocol-multi-account 工作区，保留当前未提交修改。
- 不执行行为测试、不操作 Edge、不请求真实账号。
- 版本 1.16.1；交付既有可加载目录及 ZIP。
- FreeGG 原有页面刷新桥接及内部余额结果保持独立。

## Review Focus

- 未登录或站点更新：明确失败，不保存短期凭据。
- 授权过程中切换账号：中止，不将另一账号绑定到本次名称。
- 安全验证取消或超时：关闭新增组件，正常网站和扩展仍可使用。
- 网络失败后重试：复用新授权，成功后清理临时记录。
- 验证过程中关闭弹窗：后台仍保存成功结果；其他任务消息可继续处理。

## Task 1: 原生授权和后台账号注册

- [x] 更新后台注册回归夹具，覆盖前台页面、授权失败、身份不一致和重试复用（未执行行为测试）。
- [x] 新增 `freegg-account.js` 自包含授权函数及对应回归案例（未执行行为测试）。
- [x] 更新 `background.js`，新增独立授权入口和串行保存步骤，保留快照脱敏。
- [x] 更新 manifest 权限及相关声明夹具。
- [x] 采纳代码审查：补齐原生验证查询上下文；将批量余额网络等待移出全局队列，合并最新状态；修正失效授权的恢复提示。相关回归案例已写入，按用户要求不执行。

## Task 2: 弹窗与文档

- [x] 删除 FreeGG 令牌输入框及相关样式；所有站点添加仅发送名称。
- [x] 更新 FreeGG 指引、README 和相关夹具。
- [x] 同步 manifest/package 版本为 1.16.1。

## Task 3: 打包交付

- [x] 对修改的 JS 执行 node --check，执行 git diff --check。
- [x] 打包并导出到既有目录及 ZIP，保留旧目录。
- [x] 检查安装包语法、引用资源、版本与来源一致性。
- [x] 更新唯一进度记录，交付使用步骤及未执行的真实验收项。
