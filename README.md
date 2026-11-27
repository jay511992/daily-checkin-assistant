# 多站每日签到助手（Microsoft Edge）

适用于 Microsoft Edge，按顺序处理 <https://ps.air-outer.com/>、<https://apikey.casa/>、<https://ai.chatflowsai.com/> 和 <https://xingchiapi.com/dashboard>。默认执行时间分别为北京时间 08:05、08:05、12:05 和 08:05；ChatflowsAI 不会在北京时间 12:00 前运行。

## 安装与首次使用

1. 在 Microsoft Edge 打开 `edge://extensions/`，启用“开发者模式”，点击“加载已解压的扩展程序”，选择包含 `manifest.json` 的文件夹。
2. 点击唯一的“立即执行”按钮，会按 Agent Router → apikey.casa → ChatflowsAI → 星驰 API 的顺序处理。当天已完成的站点会跳过。
3. 首次使用时，在相应任务页面手动登录或完成 GitHub 授权。登录后扩展会在同一个任务页面继续签到；需要处理验证时，完成后点击“立即执行”继续。
4. 在扩展中查看各站点签到状态和余额。设置中可为每个站点单独开关每日任务、选择时间。

只想访问某个站点时，点击弹窗顶部的站名即可在新标签页打开对应的控制台或签到页面，不会启动签到任务。

默认启用每日任务。如果安装时已过设定时间，扩展可能立即打开任务页。只在你有权使用的账号上运行，并遵守各站点的使用规则。

## 每日运行

- 浏览器保持运行时，使用扩展闹钟定时执行。电脑休眠或浏览器关闭期间不能签到；错过当日执行时间后，会在浏览器启动或唤醒后的检查中补执行当天任务，不补历史天数。
- 后台每 15 分钟检查遗漏；网络错误间隔 30 分钟重试，单站每天最多自动尝试 3 次。登录、验证码或安全验证需要本人处理。
- 各站使用独立的北京时间任务时间。自动任务按各自时间到期；ChatflowsAI 的执行时间不能早于 12:00。“立即执行”按 Agent Router → apikey.casa → ChatflowsAI → 星驰 API 串行处理，并跳过当天已签到的站点；如果在 12:00 前运行，则暂时跳过 ChatflowsAI。
- Agent Router 使用浏览器中的 GitHub 会话完成登录。只在 `GET /api/user/self` 返回的账号与本次登录一致时读取余额，以 `quota / 500000` 换算为美元；切换账号后不会与前一账号的余额比较。
- apikey.casa 在 `/redeem` 页面检查 `/api/v1/redeem/checkin` 状态，仅当日尚未签到时才提交签到，然后通过 `/api/v1/auth/me` 读取美元余额。
- ChatflowsAI 在 `/checkin/` 页面使用该站自己的登录状态，先查询 `GET /api/checkin/status`。如果 `can_checkin` 为 `false`，仅记录已签到状态和余额；只有为 `true` 时才提交 `POST /api/checkin`，再读取状态更新余额。
- 星驰 API 先在 `/dashboard` 使用当前登录状态查询北京时间当天的签到结果，只在站点明确返回未签到时提交。弹窗把跨日记录标为“上次确认奖励”；今天已签到但站点未返回金额时，不沿用昨天的金额。
- 浏览器在星驰任务中途关闭，表示本次结果未确认，不代表登录失效。自动签到开启时会按重试和每日次数限制重新查询；也可点“立即执行”。如果站点明确要求登录或验证，请先在站点完成。
- 等待超过 90 秒会提醒；任务最长等待 20 分钟。默认在站点确认签到/登录后关闭任务标签页，可在设置中关闭自动关页。

## 权限与数据

- 扩展请求 Agent Router (`ps.air-outer.com`、`agentrouter.org`)、apikey.casa、ai.chatflowsai.com 和星驰 API (`xingchiapi.com`、`api.xingchiapi.com`) 的网站权限。不申请读取 Cookie 的权限。
- 使用 `alarms` 定时，`storage` 保存设置、执行状态、余额和最近 40 条记录，`notifications` 显示结果，`declarativeNetRequestWithHostAccess` 仅临时处理 Agent Router OAuth 回调。
- 使用者无需在源码、配置文件或 GitHub 中填写账号、密码、Cookie 或令牌。apikey.casa、ChatflowsAI 和星驰 API 使用当前站点的登录状态；星驰 API 的签到请求由扩展后台发送到该站的 API 域名。
- 最近登录的用户名、确认余额所属的账号 ID、余额和签到记录保存在当前浏览器的扩展本地存储中，不会同步到 GitHub。反馈问题时请勿附上浏览器配置、会话导出、未脱敏的日志或截图。
- 扩展没有外部遥测，也没有第三方运行依赖。首次登录、授权或验证码需要本人在任务页面处理。

## 开发验证

Node.js 20+，无 npm 依赖：

```powershell
node --test tests/*.test.js
```

加载扩展后，可在扩展管理页查看 Service Worker 控制台。修改源文件后点击“重新加载”。站点奖励金额以站点实际返回值为准；自动化测试不会替代账户实际签到确认。
