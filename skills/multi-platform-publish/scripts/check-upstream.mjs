#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const vpDir = process.env.VIDEO_PUBLISHER_DIR;
const candidates = [
  vpDir ? path.join(path.resolve(vpDir), "scripts/v2/platforms/youtube.mjs") : null,
  path.join(os.homedir(), ".config/skillshare/skills/aigc/video-publisher/scripts/v2/platforms/youtube.mjs"),
  path.join(os.homedir(), ".claude/skills/video-publisher/scripts/v2/platforms/youtube.mjs"),
  path.join(os.homedir(), ".codex/skills/video-publisher/scripts/v2/platforms/youtube.mjs"),
  path.join(os.homedir(), ".gemini/config/skills/video-publisher/scripts/v2/platforms/youtube.mjs"),
].filter(Boolean);

let targetPath;
if (process.argv[2]) {
  const argPath = path.resolve(process.argv[2]);
  targetPath =
    fs.existsSync(argPath) && fs.statSync(argPath).isDirectory()
      ? path.join(argPath, "scripts/v2/platforms/youtube.mjs")
      : argPath;
} else {
  targetPath = candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

if (!fs.existsSync(targetPath)) {
  console.log(
    JSON.stringify(
      { ok: false, path: targetPath, searched: process.argv[2] ? [targetPath] : candidates, error: "File not found" },
      null,
      2,
    ),
  );
  process.exit(1);
}

const src = fs.readFileSync(targetPath, "utf8");
const checks = {
  paidPromotionRadioSupport: src.includes("VIDEO_PAID_PRODUCT_PLACEMENT_NO"),
  dataImageThumbnailPreviewSupport: /data:image\\\/\(jpeg\|png\|webp\);base64/i.test(src),
};

const ok = Object.values(checks).every(Boolean);
console.log(JSON.stringify({ ok, path: targetPath, checks }, null, 2));
process.exit(ok ? 0 : 1);
