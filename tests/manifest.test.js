import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { SITE, APIKEY_SITE, CHATFLOWS_SITE, XINGCHI_SITE, FREEGG_SITE, QINGXIANG_SITE, APIFULI_SITE } from "../core.js";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const popup = await readFile(new URL("../popup.html", import.meta.url), "utf8");
const apikeyBridge = await readFile(new URL("../apikey-bridge.js", import.meta.url), "utf8");
const chatflowsBridge = await readFile(new URL("../chatflows-bridge.js", import.meta.url), "utf8");
const xingchiBridge = await readFile(new URL("../xingchi-bridge.js", import.meta.url), "utf8");
const omniaiBridge = await readFile(new URL("../omniai-bridge.js", import.meta.url), "utf8");
const qingxiangBridge = await readFile(new URL("../qingxiang-bridge.js", import.meta.url), "utf8");
const apifuliBridge = await readFile(new URL("../apifuli-bridge.js", import.meta.url), "utf8");

test("Chrome manifest is MV3 with only the target site host permissions", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual([...manifest.host_permissions].sort(), [
    "https://agentrouter.org/*", "https://ai.chatflowsai.com/*", "https://api.xingchiapi.com/*", "https://apifuli.com/*", "https://apikey.casa/*",
    "https://freegg.app/*", "https://gogo.aiqingxiang.xyz/*", "https://openminds.one/*", "https://ps.air-outer.com/*", "https://sub.omniai.cc/*", "https://xingchiapi.com/*"
  ]);
  assert.ok(manifest.permissions.includes("declarativeNetRequestWithHostAccess"));
  assert.equal("cookies" in manifest.permissions, false);
  assert.ok(manifest.background.service_worker.endsWith(".js"));
  assert.ok(manifest.action.default_popup.endsWith(".html"));
});

test("page observation and extension bridge only run on the intended site", () => {
  assert.deepEqual(manifest.content_scripts.map(script => script.matches), [
    ["https://ps.air-outer.com/*"], ["https://ps.air-outer.com/*"], ["https://apikey.casa/*"],
    ["https://ai.chatflowsai.com/*"], ["https://xingchiapi.com/*"], ["https://freegg.app/*"], ["https://sub.omniai.cc/*"], ["https://gogo.aiqingxiang.xyz/*"], ["https://apifuli.com/*"], ["https://openminds.one/*"]
  ]);
  assert.equal(manifest.content_scripts[0].world, "MAIN");
  assert.equal(manifest.content_scripts[2].js[0], "apikey-bridge.js");
  assert.equal(manifest.content_scripts[3].js[0], "chatflows-bridge.js");
  assert.equal(manifest.content_scripts[4].js[0], "xingchi-bridge.js");
});

test("protocol account capture stays in isolated bridges limited to their declared HTTPS origins", () => {
  const captures = [
    ["apikey", "apikey-bridge.js", "https://apikey.casa/*", apikeyBridge],
    ["chatflows", "chatflows-bridge.js", "https://ai.chatflowsai.com/*", chatflowsBridge],
    ["xingchi", "xingchi-bridge.js", "https://xingchiapi.com/*", xingchiBridge],
    ["omniai", "omniai-bridge.js", "https://sub.omniai.cc/*", omniaiBridge],
    ["qingxiang", "qingxiang-bridge.js", "https://gogo.aiqingxiang.xyz/*", qingxiangBridge],
    ["apifuli", "apifuli-bridge.js", "https://apifuli.com/*", apifuliBridge]
  ];
  for (const [site, scriptName, match, source] of captures) {
    const entry = manifest.content_scripts.find(script => script.js.includes(scriptName));
    assert.deepEqual(entry.matches, [match], `${site} should only receive its own site bridge`);
    assert.notEqual(entry.world, "MAIN", `${site} account capture must use the extension isolated world`);
    assert.notEqual(entry.all_frames, true, `${site} token capture must remain in the top frame`);
    assert.match(source, /chrome\.runtime\.onMessage\.addListener/);
    assert.match(source, /CAPTURE_PROTOCOL_ACCOUNT_TOKEN/);
  }
  assert.deepEqual(manifest.permissions, ["alarms", "storage", "notifications", "declarativeNetRequestWithHostAccess", "scripting"]);
  assert.equal("cookies" in manifest.permissions, false);
});

test("popup exposes one ordered run button without a separate apikey action", () => {
  assert.match(popup, /id="run"[^>]*>立即执行</);
  assert.match(popup, /按站点顺序逐个处理已添加账号/);
  assert.match(popup, /id="chatflows-enabled"/);
  assert.match(popup, /id="chatflows-time"/);
  assert.match(popup, /min="12:00"/);
  assert.doesNotMatch(popup, /apikey-run|APIKEY_RUN_NOW/);
  assert.doesNotMatch(popup, /chatflows-run|CHATFLOWS_RUN_NOW/);
  assert.match(popup, /id="xingchi-enabled"/);
  assert.match(popup, /id="xingchi-time"/);
  assert.doesNotMatch(popup, /xingchi-run|XINGCHI_RUN_NOW/);
});

test("popup site names link directly to each user page in a new tab", () => {
  const links = Object.fromEntries([...popup.matchAll(/<a\b([^>]*)>([^<]+)<\/a>/g)]
    .map(([, attributes, name]) => [name.trim(), attributes]));
  for (const [name, url] of Object.entries({
    "Agent Router": `${SITE}/console`, "apikey.casa": `${APIKEY_SITE}/redeem`,
    ChatflowsAI: `${CHATFLOWS_SITE}/checkin/`, "星驰 API": `${XINGCHI_SITE}/dashboard`, FreeGG: `${FREEGG_SITE}/dashboard/overview`,
    "轻享站": `${QINGXIANG_SITE}/check-in`, "AI福利站": `${APIFULI_SITE}/checkin`
  })) {
    assert.ok(links[name]?.includes(`href="${url}"`), `${name} should link to ${url}`);
    assert.match(links[name], /\btarget="_blank"/);
    assert.match(links[name], /\brel="[^"]*\bnoreferrer\b/);
  }
});

test("apikey bridge waits for a browser login and never submits stored credentials", () => {
  assert.match(apikeyBridge, /waitForManualLogin/);
  assert.match(apikeyBridge, /request\("\/auth\/me"\)/);
  assert.doesNotMatch(apikeyBridge, /\/auth\/login|password|auth_token.*setItem|MARKER/);
  assert.equal(manifest.permissions.includes("cookies"), false);
  assert.doesNotMatch(popup, /apikey-email|apikey-password|已保存密码/);
});

test("ChatflowsAI checks today's status before using the page-local login token", () => {
  assert.match(chatflowsBridge, /localStorage\.getItem\("auth_token"\)/);
  assert.match(chatflowsBridge, /request\("\/api\/checkin\/status"\)/);
  assert.match(chatflowsBridge, /request\("\/api\/checkin", "POST"\)/);
  assert.match(chatflowsBridge, /can_checkin/);
  assert.match(chatflowsBridge, /CHATFLOWS_RESULT/);
  assert.doesNotMatch(chatflowsBridge, /[?&]token=|eyJ[A-Za-z0-9_-]{30,}\./);
  assert.doesNotMatch(chatflowsBridge, /chrome\.cookies|cookies\.get/);
});

test("Xingchi checks claimed_today and gates its API call through the task tab", async () => {
  assert.match(xingchiBridge, /localStorage\.getItem\("auth_token"\)/);
  assert.match(xingchiBridge, /XINGCHI_API_REQUEST/);
  assert.match(xingchiBridge, /request\("\/user\/checkin"\)/);
  assert.match(xingchiBridge, /claimed_today/);
  assert.match(xingchiBridge, /const \{ ok, body, token \} = await request\("\/user\/checkin"\)/);
  assert.match(xingchiBridge, /if \(!ok \|\| !body/);
  assert.doesNotMatch(xingchiBridge, /if \(!response\.ok/);
  assert.match(xingchiBridge, /XINGCHI_RESULT/);
  assert.doesNotMatch(xingchiBridge, /chrome\.cookies|cookies\.get|localStorage\.setItem|\/auth\/refresh/);
  assert.match(xingchiBridge, /waitForLogin/);
  assert.match(xingchiBridge, /context\.deadline - 10000/);
  const background = await readFile(new URL("../background.js", import.meta.url), "utf8");
  assert.match(background, /X-User-UI-Request/);
  assert.match(background, /message\.path === "\/user\/checkin"/);
  assert.match(background, /message\.path === "\/auth\/me" && message\.method === "GET"/);
  assert.match(background, /message\.runId === state\.run\.id/);
});

test("Agent Router schedules a retry when the balance is unavailable", async () => {
  const background = await readFile(new URL("../background.js", import.meta.url), "utf8");
  assert.match(background, /agentrouterBalanceErrorDay = day/);
  assert.match(background, /余额读取失败，将稍后重试/);
});

test("background starts the saved queue in its declared order and resumes it after a result", async () => {
  const background = await readFile(new URL("../background.js", import.meta.url), "utf8");
  assert.match(background, /if \(task === "agentrouter"\) return startRun\(sequence\.manual\);\s*if \(task === "apikey"\) return startApikeyTask\(sequence\.manual\);\s*if \(task === "chatflows"\) return startChatflowsTask\(sequence\.manual\);\s*if \(task === "xingchi"\) return startXingchiTask\(sequence\.manual\);\s*if \(task === "freegg"\) return startFreeggTask\(sequence\.manual\);/);
  assert.match(background, /if \(sequence\)\s*\{\s*await startSequenceNext\(\);/);
  assert.match(background, /if \(message\.type === "RUN_NOW"\) return startSequence\(true\);/);
  assert.match(background, /message\.type === "CHATFLOWS_RESULT"/);
  assert.match(background, /message\.type === "XINGCHI_RESULT"/);
  assert.match(background, /clock\(Date\.now\(\), "Asia\/Shanghai"\)\.minutes < 12 \* 60/);
});

test("FreeGG legacy page refresh keeps its isolated DOM bridge separate from explicit authorization", async () => {
  const bridge = await readFile(new URL("../freegg-bridge.js", import.meta.url), "utf8");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const script = manifest.content_scripts.find(entry => entry.js.includes("freegg-bridge.js"));
  assert.equal(pkg.version, manifest.version);
  assert.deepEqual(script.matches, [`${FREEGG_SITE}/*`]);
  assert.equal(script.run_at, "document_start");
  assert.notEqual(script.world, "MAIN");
  assert.notEqual(script.all_frames, true);
  for (const permission of ["cookies", "webRequest"]) assert.equal(manifest.permissions.includes(permission), false);
  assert.equal(manifest.permissions.includes("scripting"), true);
  assert.doesNotMatch(bridge, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|POST|localStorage|sessionStorage|document\.cookie|chrome\.storage|\.click\s*\(|\.submit\s*\(/);
  assert.match(bridge, /FREEGG_TASK_CONTEXT/);
  assert.match(bridge, /FREEGG_TASK_RESULT/);
});

test("OmniAI bridge is restricted to its own site and adds no credential permissions", async () => {
  const bridge = await readFile(new URL("../omniai-bridge.js", import.meta.url), "utf8");
  const script = manifest.content_scripts.find(entry => entry.js.includes("omniai-bridge.js"));
  assert.ok(manifest.host_permissions.includes("https://sub.omniai.cc/*"));
  assert.deepEqual(script.matches, ["https://sub.omniai.cc/*"]);
  assert.equal(script.run_at, "document_start");
  assert.notEqual(script.world, "MAIN");
  assert.notEqual(script.all_frames, true);
  assert.match(bridge, /OMNIAI_TASK_CONTEXT/);
  assert.match(bridge, /OMNIAI_TASK_RESULT/);
  assert.deepEqual(manifest.permissions, ["alarms", "storage", "notifications", "declarativeNetRequestWithHostAccess", "scripting"]);
  assert.doesNotMatch(bridge, /chrome\.storage|chrome\.cookies|document\.cookie|localStorage\.setItem|\?token=/);
});
