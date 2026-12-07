# 轻享站签到接入

新增站点“轻享站”，入口为 `https://gogo.aiqingxiang.xyz/check-in`。沿用现有 Edge MV3 扩展的顺序执行、账号管理、登录续期及精简界面。

## 接入方式

采用独立站点适配，并复用现有调度和多账号框架。站点公开页面脚本 `index-CdvsiDnn.js`、`checkIn-D_0fSCVB.js`、`CheckInView-CmOJ9nsJ.js` 显示：

- 登录使用 `auth_token`、`refresh_token`、`token_expires_at`，刷新锁为 `sub2api-auth-token-refresh`。
- 今日状态为 `GET /api/v1/check-in/status`；提交为 `POST /api/v1/check-in`。
- 状态使用 `enabled`、`checked_in_today`、`today_reward`、`balance`；提交结果使用 `already_checked_in`、`reward_amount`。
- 本人资料与续期分别使用 `/api/v1/auth/me`、`/api/v1/auth/refresh`。

复用 OmniAI 的接口路径和字段无法正确签到；仅模拟页面按钮点击也不能满足已添加账号关闭网页后的执行方式。因此为轻享站分别实现页面会话和多账号协议适配。

## 行为

- 标识 `qingxiang`，默认开启，每日北京时间 `08:05`；手动与自动队列均在 OmniAI 后执行。
- 无已添加账号时打开该站签到任务页，使用页面当前登录。登录后继续执行；登录失效或安全验证给出对应提示。
- 已添加账号时按添加顺序执行，各账号单独记录当天状态。添加只读取本人资料；支持保留历史的“更新登录”、自动续期和独立刷新美元余额。
- 只有状态明确为 `enabled === true` 且 `checked_in_today === false` 才提交；当天已签到、暂停、响应异常、取消或账号身份不一致均不提交。提交冲突后仅重新查询状态。
- 使用服务器确认的今日奖励与余额，不把预告奖励当到账，不把历史奖励当今日奖励；日志与弹窗不返回凭据或原始服务错误。
- 新增权限仅为 `https://gogo.aiqingxiang.xyz/*`，不新增扩展权限类型或运行依赖。
- 更新版本为 `1.17.0`，同步安装说明，生成并 smoke 检查可安装包。

## 验收

自动化覆盖调度、单账号任务、账号捕获、刷新续期、协议签到、去重、错误与身份边界、弹窗设置与跨日显示。实际浏览器已检查新增行及设置；2026-12-07 在原 Edge 安装位置重载 1.17.0，确认原扩展 ID、既有账号、定时设置及历史记录保留。真实登录账号的今日已签到识别通过，奖励及余额与网站页面一致。未签到时首次领取、多账号切换和跨日续期仍按 README 的轻享站实机验收清单确认。
