# OpenMinds 每日领取

入口 `https://openminds.one/custom/claim`，标识 `openminds`，名称 OpenMinds。放在 AI福利站之后执行，默认每日北京时间 `08:05`，提供独立开关、账号操作和美元余额。

## 接口与行为

2026-12-07 核对公开的 `CustomPageView-DoiZBv_z.js` 与 `/claim/` 页面源代码；真实 Edge 页面显示今日已领取及“明天再来”。自定义页面嵌入同源 `/claim/`，领取不是普通 Sub2API 的签到接口。

- 读取本人资料 `GET /api/v1/auth/me`，使用网站的 `auth_token`。沿用已有刷新凭据、账号身份核对、会话同步和多账号队列。
- 状态 `GET /claim/api/status` 返回原始对象，使用 `enabled`、`claimed_today`、`claimed_amount`、`available`、`balance`。领取为 `POST /claim/api/daily`。
- `claimed_today === true` 表示今天已领取，对应“明天再来”，只读确认，不重复 POST。没有今日金额时不复用旧金额。
- 仅启用、明确未领取且 `available >= 0.01` 才提交；`available < 0.01` 显示余额已满，不能记为签到成功。暂停、异常、身份不符、取消不提交。
- POST 后重新查询状态，确认 `claimed_today === true` 才报告成功；金额取确认后的 `claimed_amount`，不把 `target_usd` 或预告额度当作到账。冲突只复查，不重发。
- 已添加账号关闭网页后可执行；未添加账号使用顶层任务页等待正常登录。任务结果校验顶层、来源、任务 ID、当前 URL 和期限。
- 显示美元奖励与余额、跨日历史；新增 `https://openminds.one/*` 权限，版本 `1.20.0`，同步源码、说明和 ZIP。

## 实现选择

独立实现本站领取协议，复用现有调度、账号和弹窗。普通签到接口与本站不符；只点击 iframe 按钮无法支持现有的关闭网页后多账号执行。

## 验收

自动化验证查询先于提交、已领取去重、余额已满、暂停、异常、冲突、取消、身份、会话续期、调度与弹窗。打包后实际加载产物检查资源和运行路径。真实环境确认已领取状态；首次领取、次日定时与真实过期续期如无法在当前已领取账号验证，列入 README 验收清单。
