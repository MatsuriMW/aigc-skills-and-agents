#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseFlags, runEgo } from "./ego-runner.mjs";

const TIKTOK_UPLOAD_URL = "https://www.tiktok.com/tiktokstudio/upload?from=webapp";

function usage() {
  console.log(`Usage:
  publish-tiktok.mjs inspect [--space-id <id>] [--space-name <name>]
  publish-tiktok.mjs draft --package <tiktok.json> [--space-id <id>] [--space-name <name>] [--screenshot <path>]
  publish-tiktok.mjs publish --space-id <id> --expect-caption <snippet> --confirm-publish [--screenshot <path>]`);
}

const { flags } = parseFlags(process.argv.slice(2));
const cmd = process.argv[2];

if (!cmd || cmd === "--help" || cmd === "-h" || flags.help) {
  usage();
  process.exit(0);
}

function selectSpaceSnippet(spaceId, spaceName) {
  if (spaceId) {
    return `
const entry = (await listTaskSpaces()).find(s => s.id === ${spaceId});
if (!entry) throw new Error("TaskSpace not found: ${spaceId}");
const task = entry.ownership === "user" ? await claimTaskSpace(${spaceId})
  : entry.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(${spaceId})
  : await taskSpace(${spaceId});
const tabs = await task.tabs();
const hit = tabs.find(t => /tiktok\\.com/.test(t.url || "")) || tabs[0];
const page = hit?.label ? task.page(hit.label) : ((await task.pages())[0] ?? await task.adopt(hit.page));
`;
  }
  return `
const task = await taskSpace(${JSON.stringify(spaceName)});
const page = (await task.pages())[0] ?? task.page("p1");
`;
}

if (cmd === "inspect") {
  const spaceId = flags["space-id"] ? Number(flags["space-id"]) : null;
  const spaceName = String(flags["space-name"] || "video publisher tiktok draft");
  const script = `
${selectSpaceSnippet(spaceId, spaceName)}
if (!/tiktokstudio\\/upload/.test(await page.url())) {
  await page.goto(${JSON.stringify(TIKTOK_UPLOAD_URL)}, { waitUntil: "domcontentloaded", timeout: 30000 });
}
await page.waitForTimeout(4000);
const info = await page.evaluate(() => {
  const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim();
  const loginWall = /\\/login/.test(location.href) || (/Log in to TikTok|登录 TikTok/i.test(text) && !document.querySelector('input[type="file"][accept*="video"]'));
  const captcha = /Drag the slider|Verify to continue|captcha/i.test(text);
  const hasVideoInput = Boolean(document.querySelector('input[type="file"][accept*="video"]'));
  return { href: location.href, loginWall, captcha, hasVideoInput, snippet: text.slice(0, 300) };
});
if (info.loginWall || info.captcha) {
  await task.handOff();
  console.log(JSON.stringify({ ok: false, code: info.captcha ? "CAPTCHA_REQUIRED" : "AUTH_REQUIRED", taskSpaceId: task.spaceId, info }));
  process.exit(0);
}
console.log(JSON.stringify({ ok: info.hasVideoInput, taskSpaceId: task.spaceId, info }));
`;
  const res = runEgo(script);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

if (cmd === "draft") {
  if (!flags.package) {
    usage();
    process.exit(2);
  }
  const pkgPath = path.resolve(flags.package);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (!pkg.caption || !pkg.videoPath || !fs.existsSync(pkg.videoPath)) {
    throw new Error(`Invalid TikTok package (${pkgPath}): require non-empty caption and existing videoPath`);
  }
  if (pkg.coverPath && !fs.existsSync(pkg.coverPath)) {
    throw new Error(`TikTok coverPath missing: ${pkg.coverPath}`);
  }
  const tags = Array.isArray(pkg.tags) ? pkg.tags.map((t) => `#${String(t).replace(/^#/, "")}`).join(" ") : "";
  const fullCaption = tags ? `${pkg.caption.trim()}\n${tags}` : pkg.caption.trim();
  const expectSnippet = pkg.caption.trim().slice(0, 20);
  const spaceId = flags["space-id"] ? Number(flags["space-id"]) : null;
  const spaceName = String(flags["space-name"] || "video publisher tiktok draft");
  const screenshotPath = flags.screenshot ? path.resolve(flags.screenshot) : "";

  const script = `
${selectSpaceSnippet(spaceId, spaceName)}
const uploadUrl = ${JSON.stringify(TIKTOK_UPLOAD_URL)};
const videoPath = ${JSON.stringify(path.resolve(pkg.videoPath))};
const coverPath = ${JSON.stringify(pkg.coverPath ? path.resolve(pkg.coverPath) : "")};
const fullCaption = ${JSON.stringify(fullCaption)};
const expectSnippet = ${JSON.stringify(expectSnippet)};
const screenshotPath = ${JSON.stringify(screenshotPath)};

async function dismissOverlays() {
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll("button, [role=button]")];
    const gotIt = btns.find(b => /^(知道了|Got it|OK|Skip|跳过)$/i.test((b.innerText || "").trim()));
    if (gotIt) gotIt.click();
  });
}

if (!/tiktokstudio\\/upload/.test(await page.url())) {
  await page.goto(uploadUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
}
await page.waitForTimeout(3500);

const auth = await page.evaluate(() => {
  const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim();
  const hasAny = Boolean(document.querySelector('input[type="file"][accept*="video"], div.public-DraftEditor-content[contenteditable="true"]'));
  const loginWall = /\\/login/.test(location.href) || (/Log in to TikTok|登录 TikTok/i.test(text) && !hasAny);
  const captcha = /Drag the slider|Verify to continue|captcha/i.test(text);
  return { href: location.href, loginWall, captcha };
});
if (auth.loginWall || auth.captcha) {
  await task.handOff();
  console.log(JSON.stringify({ ok: false, code: auth.captcha ? "CAPTCHA_REQUIRED" : "AUTH_REQUIRED", taskSpaceId: task.spaceId, href: auth.href }));
  process.exit(0);
}

await page.evaluate(() => {
  if (window.__TIKTOK_DRAFT_FINAL_GUARD__?.armed) return;
  const state = { armed: true, blockedAttempts: 0, releaseForConfirmedPublish() { state.armed = false; return { ok: true }; } };
  document.addEventListener("click", (e) => {
    if (!state.armed) return;
    const btn = e.target?.closest?.('button, [role="button"]');
    if (!btn) return;
    const label = String(btn.innerText || btn.textContent || "").trim();
    const isPost = btn.matches?.('[data-e2e="post_video_button"]') || /^(Post|发布|發佈)$/i.test(label);
    if (!isPost) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    state.blockedAttempts += 1;
  }, true);
  window.__TIKTOK_DRAFT_FINAL_GUARD__ = state;
});

// Close stray cover modal if left open from an earlier interrupted run
await page.evaluate(() => {
  const cancelBtn = [...document.querySelectorAll("div.cover-edit-footer button, [class*='cover-edit'] button, button.header-button")]
    .find(b => /^(取消|Cancel)$/i.test((b.innerText || "").trim()));
  if (cancelBtn) cancelBtn.click();
});
await page.waitForTimeout(500);

const alreadyUploaded = await page.evaluate(() => Boolean(document.querySelector('div.public-DraftEditor-content[contenteditable="true"], div[contenteditable="true"]')));
if (!alreadyUploaded) {
  await page.waitForFunction(() => Boolean(document.querySelector('input[type="file"][accept*="video"]')), undefined, { timeout: 20000 });
  await page.setInputFiles('input[type="file"][accept*="video"]', [videoPath]);
  await page.waitForSelector('div.public-DraftEditor-content[contenteditable="true"], div[contenteditable="true"]', { timeout: 60000 });
  await page.waitForTimeout(1500);
}

await dismissOverlays();
await page.waitForTimeout(500);
await dismissOverlays();

await page.click('div.public-DraftEditor-content[contenteditable="true"], div[contenteditable="true"]', { label: "focus TikTok caption" });
await page.keyboard.press("ControlOrMeta+a");
await page.keyboard.press("Backspace");
await page.keyboard.paste(fullCaption);
await page.waitForTimeout(800);

let coverUploaded = false;
if (coverPath) {
  const hasEditCover = await page.evaluate(() => Boolean(document.querySelector("div.edit-container")));
  if (hasEditCover) {
    await page.click("div.edit-container", { label: "open TikTok edit cover" });
    await page.waitForFunction(() => Boolean(document.querySelector('input[type="file"][accept*="image"]')), undefined, { timeout: 10000 });
    await page.setInputFiles('input[type="file"][accept*="image"]', [coverPath]);
    await page.waitForTimeout(2500);
    await page.evaluate(() => {
      const saveBtn = [...document.querySelectorAll("button.header-button, div.cover-edit-footer button, button")]
        .find(b => /^(保存|Save|Done|确认|Confirm)$/i.test((b.innerText || "").trim()) && !b.disabled && b.getAttribute("aria-disabled") !== "true");
      if (saveBtn) saveBtn.click();
    });
    await page.waitForTimeout(1500);
    coverUploaded = await page.evaluate(() => !document.querySelector('input[type="file"][accept*="image"]'));
  }
}

let state = null;
for (let i = 0; i < 90; i++) {
  await page.waitForTimeout(2000);
  state = await page.evaluate((needle) => {
    const text = (document.body?.innerText || "").replace(/\\s+/g, " ");
    const editorText = (document.querySelector('div.public-DraftEditor-content[contenteditable="true"], div[contenteditable="true"]')?.innerText || "").replace(/\\s+/g, " ");
    const captionMatched = editorText.includes(needle);
    const uploading = /Uploading|正在上传|还剩\\s*\\d+\\s*(?:秒|分钟)/i.test(text);
    const btn = document.querySelector('[data-e2e="post_video_button"]')
      || [...document.querySelectorAll("button")].find(b => /^(Post|发布|發佈)$/i.test((b.innerText || "").trim()));
    const postButtonEnabled = Boolean(btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true");
    const captcha = /Drag the slider|Verify to continue|captcha/i.test(text);
    const errorMsg = (text.match(/(?:Upload failed|Failed to upload|上传失败|Video format is not supported|too long)[^.]*/i) || [])[0] || "";
    return { captionMatched, uploading, postButtonEnabled, captcha, errorMsg, editorSample: editorText.slice(0, 120) };
  }, expectSnippet);
  if (state.captcha || state.errorMsg) break;
  if (state.captionMatched && !state.uploading && state.postButtonEnabled) break;
}

if (state?.captcha) await task.handOff();
if (screenshotPath) await page.screenshot({ path: screenshotPath });
const ok = Boolean(state?.captionMatched && !state?.uploading && state?.postButtonEnabled && !state?.captcha && !state?.errorMsg && (!coverPath || coverUploaded));
console.log(JSON.stringify({ ok, taskSpaceId: task.spaceId, coverUploaded, ...state, screenshotPath }));
`;
  const res = runEgo(script, 260_000);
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
  const expectCaption = String(flags["expect-caption"] || "").trim();
  const screenshotPath = flags.screenshot ? path.resolve(flags.screenshot) : "";
  if (!Number.isInteger(spaceId) || !expectCaption) {
    usage();
    process.exit(2);
  }

  const pubScript = `
const spaceId = ${spaceId};
const expectCaption = ${JSON.stringify(expectCaption)};
const screenshotPath = ${JSON.stringify(screenshotPath)};
const entry = (await listTaskSpaces()).find(s => s.id === spaceId);
if (!entry) throw new Error("TaskSpace not found: " + spaceId);
const task = entry.ownership === "user" ? await claimTaskSpace(spaceId)
  : entry.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(spaceId)
  : await taskSpace(spaceId);
const tabs = await task.tabs();
const hit = tabs.find(t => /tiktok\\.com/.test(t.url || "")) || tabs[0];
const page = hit?.label ? task.page(hit.label) : ((await task.pages())[0] ?? await task.adopt(hit.page));

const pre = await page.evaluate((needle) => {
  const editorText = (document.querySelector('div.public-DraftEditor-content[contenteditable="true"], div[contenteditable="true"]')?.innerText || "").replace(/\\s+/g, " ");
  const btn = document.querySelector('[data-e2e="post_video_button"]')
    || [...document.querySelectorAll("button")].find(b => /^(Post|发布|發佈)$/i.test((b.innerText || "").trim()));
  const btnDisabled = !btn || Boolean(btn.disabled) || btn.getAttribute("aria-disabled") === "true";
  return { url: location.href, captionOk: editorText.includes(needle), btnDisabled };
}, expectCaption);
if (!pre.captionOk || pre.btnDisabled) {
  throw new Error("TikTok pre-publish check failed: " + JSON.stringify(pre));
}

const released = await page.evaluate(() => window.__TIKTOK_DRAFT_FINAL_GUARD__?.releaseForConfirmedPublish?.() ?? { ok: true, noGuard: true });
if (!released?.ok) throw new Error("Failed to release guard: " + JSON.stringify(released));

await page.evaluate(() => {
  const btn = document.querySelector('[data-e2e="post_video_button"]')
    || [...document.querySelectorAll("button")].find(b => /^(Post|发布|發佈)$/i.test((b.innerText || "").trim()));
  if (!btn) throw new Error("TikTok Post button disappeared");
  btn.click();
});

let result = null;
for (let i = 0; i < 15; i++) {
  await page.waitForTimeout(2000);
  result = await page.evaluate(() => {
    const text = (document.body?.innerText || "").replace(/\\s+/g, " ");
    const captcha = /Drag the slider|Verify to continue|captcha/i.test(text);
    const confirmed = /Your video is being uploaded to TikTok|Manage your posts|管理(?:你的)?作品|你的视频已发布|视频已发布|发布成功|已上传到 TikTok/i.test(text) || /tiktokstudio\\/content/.test(location.href);
    const dialogs = [...document.querySelectorAll('[role="dialog"], .TUXModal, [class*="modal"]')]
      .map(d => (d.innerText || "").replace(/\\s+/g, " ").trim())
      .filter(Boolean);
    return { url: location.href, confirmed, captcha, dialogs, snippet: text.slice(0, 350) };
  });
  if (result.confirmed || result.captcha || result.dialogs?.length) break;
}
if (result?.captcha) await task.handOff();
if (screenshotPath) await page.screenshot({ path: screenshotPath });
console.log(JSON.stringify({ ok: Boolean(result?.confirmed && !result?.captcha), spaceId, ...result }));
`;
  const res = runEgo(pubScript);
  if (res.confirmed && !res.captcha) {
    runEgo(`const t = await taskSpace(${spaceId}); await t.finish({ keep: [] }); console.log(JSON.stringify({ closed: true, spaceId: ${spaceId} }));`);
  }
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

usage();
process.exit(2);
