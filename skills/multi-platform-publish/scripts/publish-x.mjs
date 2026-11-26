#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseFlags, runEgo } from "./ego-runner.mjs";

function usage() {
  console.log(`Usage:
  publish-x.mjs draft --package <x.json> [--space-name <name>] [--screenshot <path>]
  publish-x.mjs publish --space-id <id> --expect-text <snippet> --confirm-publish [--screenshot <path>]`);
}

const { flags } = parseFlags(process.argv.slice(2));
const cmd = process.argv[2];

if (!cmd || cmd === "--help" || cmd === "-h" || flags.help) {
  usage();
  process.exit(0);
}

if (cmd === "draft") {
  if (!flags.package) {
    usage();
    process.exit(2);
  }
  const pkgPath = path.resolve(flags.package);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (!pkg.text || !pkg.videoPath || !fs.existsSync(pkg.videoPath)) {
    throw new Error(`Invalid package (${pkgPath}): require non-empty text and existing videoPath`);
  }
  const spaceName = String(flags["space-name"] || "video publisher x draft");
  const screenshotPath = flags.screenshot ? path.resolve(flags.screenshot) : "";
  const expectSnippet = pkg.text.trim().split("\n")[0].slice(0, 16);

  const call1 = `
const spaceName = ${JSON.stringify(spaceName)};
const tweetText = ${JSON.stringify(pkg.text)};
const videoPath = ${JSON.stringify(path.resolve(pkg.videoPath))};
const expectSnippet = ${JSON.stringify(expectSnippet)};
const screenshotPath = ${JSON.stringify(screenshotPath)};

const task = await taskSpace(spaceName);
const page = (await task.pages())[0] ?? task.page("p1");
await page.goto("https://x.com/compose/post", { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2500);

const preCheck = await page.evaluate(() => {
  const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim();
  const isLogin = /\\/login|\\/i\\/flow\\/login/.test(location.href) || (/Sign in to X|登录 X/i.test(text) && !document.querySelector('[data-testid=tweetTextarea_0]'));
  const isCaptcha = /Verify you are a human|Authenticate|Arkose|captcha/i.test(text);
  return { href: location.href, isLogin, isCaptcha };
});
if (preCheck.isLogin || preCheck.isCaptcha) {
  await task.handOff();
  console.log(JSON.stringify({ ok: false, code: preCheck.isCaptcha ? "CAPTCHA_REQUIRED" : "AUTH_REQUIRED", taskSpaceId: task.spaceId, href: preCheck.href }));
  process.exit(0);
}

await page.waitForSelector('[role="dialog"] [data-testid=tweetTextarea_0]', { timeout: 20000 });
await page.waitForFunction(() => Boolean(document.querySelector('[role="dialog"] input[data-testid=fileInput]')), undefined, { timeout: 20000 });

await page.evaluate(() => {
  if (window.__X_DRAFT_FINAL_GUARD__?.armed) return;
  const state = { armed: true, blockedAttempts: 0, releaseForConfirmedPublish() { state.armed = false; return { ok: true }; } };
  document.addEventListener("click", (e) => {
    if (!state.armed) return;
    if (!e.target?.closest?.("[data-testid=tweetButton], [data-testid=tweetButtonInline]")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    state.blockedAttempts += 1;
  }, true);
  window.__X_DRAFT_FINAL_GUARD__ = state;
});

await page.click('[role="dialog"] [data-testid=tweetTextarea_0]', { label: "focus X compose box" });
await page.keyboard.paste(tweetText);
await page.waitForTimeout(600);

const pasted = await page.evaluate(() => document.querySelector('[role="dialog"] [data-testid=tweetTextarea_0]')?.innerText || "");
const textMatched = pasted.includes(expectSnippet);
await page.setInputFiles('[role="dialog"] input[data-testid=fileInput]', [videoPath]);

let s = null;
for (let i = 0; i < 90; i++) {
  await page.waitForTimeout(2000);
  s = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]') || document;
    const bodyText = (dialog.innerText || "").replace(/\\s+/g, " ");
    const alerts = [...document.querySelectorAll('[role="alert"], [data-testid="toast"]')].map(e => (e.innerText || "").replace(/\\s+/g, " ").trim()).filter(Boolean);
    const errorToast = alerts.find(t => /2:20|140|exceed|too long|couldn't|failed|unable|超过|无法|错误|error/i.test(t)) || "";
    const uploading = /Uploading\\s*\\(\\d+%\\)|正在上传\\s*\\(\\d+%\\)|Processing/i.test(bodyText);
    const hasMedia = Boolean(dialog.querySelector("video, [data-testid=attachments], button[aria-label*='Remove'], button[aria-label*='移除']"));
    const postBtn = dialog.querySelector("[data-testid=tweetButton], [data-testid=tweetButtonInline]");
    const postButtonEnabled = Boolean(postBtn && !postBtn.disabled && postBtn.getAttribute("aria-disabled") !== "true");
    return { uploading, hasMedia, postButtonEnabled, errorToast, alerts };
  });
  if (s.errorToast) break;
  if (s.hasMedia && !s.uploading && s.postButtonEnabled) break;
}
if (screenshotPath) await page.screenshot({ path: screenshotPath });
const ok = Boolean(textMatched && s?.hasMedia && !s?.uploading && s?.postButtonEnabled && !s?.errorToast);
console.log(JSON.stringify({ ok, taskSpaceId: task.spaceId, textMatched, ...s, screenshotPath }));
`;
  const res = runEgo(call1);
  if (res.ok && res.taskSpaceId != null) {
    runEgo(`const t = await taskSpace(${Number(res.taskSpaceId)}); await t.finish({ keep: ["p1"] }); console.log(JSON.stringify({ kept: true, taskSpaceId: ${Number(res.taskSpaceId)} }));`);
  }
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

if (cmd === "publish") {
  if (!flags["confirm-publish"]) {
    console.error(JSON.stringify({ ok: false, error: "Refusing to publish without explicit --confirm-publish flag" }));
    process.exit(2);
  }
  const spaceId = Number(flags["space-id"]);
  const expectText = String(flags["expect-text"] || "").trim();
  const screenshotPath = flags.screenshot ? path.resolve(flags.screenshot) : "";
  if (!Number.isInteger(spaceId) || !expectText) {
    usage();
    process.exit(2);
  }

  const pubScript = `
const spaceId = ${spaceId};
const expectText = ${JSON.stringify(expectText)};
const screenshotPath = ${JSON.stringify(screenshotPath)};
const entry = (await listTaskSpaces()).find(s => s.id === spaceId);
if (!entry) throw new Error("TaskSpace not found: " + spaceId);
const task = entry.ownership === "user" ? await claimTaskSpace(spaceId)
  : entry.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(spaceId)
  : await taskSpace(spaceId);
const page = (await task.pages())[0] ?? await task.adopt((await task.tabs())[0].page);

const pre = await page.evaluate((needle) => {
  const box = document.querySelector('[role="dialog"] [data-testid=tweetTextarea_0]');
  const text = box?.innerText || "";
  const hasVideo = Boolean(document.querySelector('[role="dialog"] video, [role="dialog"] [data-testid=attachments]'));
  const btn = document.querySelector('[role="dialog"] [data-testid=tweetButton]');
  const btnDisabled = !btn || Boolean(btn.disabled) || btn.getAttribute("aria-disabled") === "true";
  return { textOk: text.includes(needle), hasVideo, btnDisabled };
}, expectText);
if (!pre.textOk || !pre.hasVideo || pre.btnDisabled) {
  throw new Error("X draft pre-publish check failed: " + JSON.stringify(pre));
}

const released = await page.evaluate(() => window.__X_DRAFT_FINAL_GUARD__?.releaseForConfirmedPublish?.() ?? { ok: true, noGuard: true });
if (!released?.ok) throw new Error("Failed to release guard: " + JSON.stringify(released));

await page.click('[role="dialog"] [data-testid=tweetButton]', { label: "publish confirmed X post" });

let tweetUrl = "";
let toastText = "";
let dialogClosed = false;
for (let i = 0; i < 13; i++) {
  await page.waitForTimeout(2000);
  const s = await page.evaluate(() => {
    const toasts = [...document.querySelectorAll('[data-testid="toast"], [role="alert"]')].map(t => ({
      text: (t.innerText || "").replace(/\\s+/g, " ").trim(),
      href: t.querySelector('a[href*="/status/"]')?.href || ""
    }));
    const hit = toasts.find(t => t.href || /sent|已发送|发布|View/i.test(t.text));
    const hasDialogBox = Boolean(document.querySelector('[role="dialog"] [data-testid=tweetTextarea_0]'));
    return { hit, hasDialogBox };
  });
  if (s.hit) {
    toastText = s.hit.text;
    if (s.hit.href) tweetUrl = s.hit.href;
  }
  if (!s.hasDialogBox) {
    dialogClosed = true;
    break;
  }
}
if (screenshotPath) await page.screenshot({ path: screenshotPath });
const confirmed = Boolean(dialogClosed && (tweetUrl || toastText));
console.log(JSON.stringify({ ok: confirmed, spaceId, confirmed, dialogClosed, tweetUrl, toastText }));
`;
  const res = runEgo(pubScript);
  if (res.confirmed) {
    runEgo(`const t = await taskSpace(${spaceId}); await t.finish({ keep: [] }); console.log(JSON.stringify({ closed: true, spaceId: ${spaceId} }));`);
  }
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

usage();
process.exit(2);
