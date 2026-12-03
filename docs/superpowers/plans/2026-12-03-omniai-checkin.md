# OmniAI 每日签到接入实施计划

> **交给自动化实现者：**按顺序逐项实施，每项完成对应测试后再进入下一项。

**目标：** 将 OmniAI 每日签到接入助手现有的按序执行、定时调度、状态展示与设置。

**架构：** OmniAI 页面 bridge 在原 origin 内读取页面已有 `auth_token`，先 GET `/api/checkin/status`，仅当 `can_checkin` 为真时 POST `/api/checkin`；后台严格限制任务来源和 runId，并只保存筛选后的状态与金额。其他站点的流程维持不变。

**技术栈：** MV3 扩展、原生 JavaScript、Node.js `node:test`。

**设计：** `docs/superpowers/specs/2026-12-03-omniai-checkin-design.md`

## 全局约束

- 不申请 Cookie、webRequest 或 scripting 权限，不把 token 传出页面或写入扩展存储。
- 新任务默认开启，独立设置北京时间 08:05；当天完成或已签到后跳过。
- 保留工作树已有的 FreeGG、星驰及其他未提交变更。

## 重点验收风险

- 状态响应缺失/损坏：不得签到，错误不得记成功；bridge 测试覆盖。
- 未登录或 token 失效：不得 POST；回报需登录，测试覆盖。
- 已签到：不提交 POST，记录当天完成并继续队列，测试覆盖。
- iframe、错误来源 origin/tab、错误 runId、导航离开 `/checkin/`：worker 拒绝结果，测试覆盖。
- 页面按钮的 query 参数是嵌入上下文，不属于必要凭证；任务打开稳定原页 `/checkin/`，沿用该站 origin 的会话。

### Task 1: Core 配置和 OmniAI 页面 bridge

**文件：** `core.js`、`manifest.json`、`package.json`、`tests/core.test.js`、`tests/manifest.test.js`，新增 `omniai-bridge.js`、`tests/omniai-bridge.test.js`、`tests/helpers/omniai-bridge.js`。

**接口：** `core.js` 导出 `OMNIAI_SITE` 并加入 `omniaiEnabled` / `omniaiTime`。bridge 使用 `OMNIAI_TASK_CONTEXT` 与 `OMNIAI_TASK_RESULT`；结果仅包含已知状态/金额，不包含 token。

- [ ] 先写核心配置、站点权限和 bridge 协议测试：默认/验证/时区时间/队列位置；精确 origin/host；未签到只 POST 一次、已签到不 POST、失败不记录成功。
- [ ] 运行新增测试并确认因尚未实现 OmniAI 而失败。
- [ ] 实现最小 core/manifest 和页面 bridge。
- [ ] 运行相关测试并确认通过。

### Task 2: 后台任务生命周期

**文件：** `background.js`、`tests/manifest.test.js`，新增 `tests/omniai-background.test.js`、`tests/helpers/omniai-worker.js`。

**接口：** 后台仅授权来自 `sub.omniai.cc` 当前任务顶层页面、当前 tab、匹配 runId 且未过期的消息；成功结果还要求仍在 `/checkin/`。

- [ ] 先写 worker 测试：手动启动、今日去重、调度与重试次数、来源校验、token 不持久化、已签到/错误结果路径。
- [ ] 运行新增 worker 测试并观察缺少 OmniAI 支持的失败。
- [ ] 把 OmniAI 加入任务启动、顺序跳过/派发、闹钟、完成/重试、恢复/关闭/取消路径。
- [ ] 运行相关 worker 测试并确认通过。

### Task 3: 弹窗、文档和验收

**文件：** `popup.html`、`popup.js`、`popup.css`、`README.md`、`tests/manifest.test.js`，新增 `tests/omniai-popup.test.js`。

- [ ] 写弹窗测试并运行确认 OmniAI 断言失败：站点链接、状态、开关和时间值、保存回读、任务顺序。
- [ ] 实现链接/状态/独立定时设置和六站顺序文档，更新权限/数据描述。
- [ ] 同步 `manifest.json` 与 `package.json` 版本，并更新测试精确断言。
- [ ] 运行 `node --test tests/*.test.js` 全套测试。
- [ ] 检查扩展 manifest 和源码作为已加载扩展入口的 smoke；在 OmniAI 页面当天已签到的条件下确认不会再次 POST。
