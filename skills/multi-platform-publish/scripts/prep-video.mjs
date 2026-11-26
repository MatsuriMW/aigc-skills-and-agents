#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BARE_URL_RE = /(?:https?:\/\/|www\.|(?:^|[\s(])(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|ai|dev|app|co)(?:[\/\s)]|$))/iu;

/**
 * Inspect top-level ISO BMFF / MP4 atoms and check whether `moov` appears before `mdat`.
 */
export function inspectMp4Atoms(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    const size = stat.size;
    const atoms = [];
    let pos = 0;
    const header = Buffer.alloc(16);
    while (pos + 8 <= size && atoms.length < 32) {
      fs.readSync(fd, header, 0, 16, pos);
      let boxSize = header.readUInt32BE(0);
      const type = header.subarray(4, 8).toString("ascii");
      if (boxSize === 1) {
        if (pos + 16 > size) break;
        boxSize = Number(header.readBigUInt64BE(8));
      } else if (boxSize === 0) {
        boxSize = size - pos;
      }
      atoms.push({ type, offset: pos, size: boxSize });
      if (boxSize < 8) break;
      pos += boxSize;
    }
    const moovIdx = atoms.findIndex((a) => a.type === "moov");
    const mdatIdx = atoms.findIndex((a) => a.type === "mdat");
    const faststart = moovIdx >= 0 && mdatIdx >= 0 && moovIdx < mdatIdx;
    return { path: filePath, sizeBytes: size, faststart, atoms };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Losslessly remux MP4 with `-movflags +faststart` if `moov` is not already before `mdat`.
 */
export function ensureFaststart(inputPath, outputPath) {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input video not found: ${inputPath}`);
  }
  const before = inspectMp4Atoms(inputPath);
  const resolvedOut = outputPath ? path.resolve(outputPath) : inputPath;
  if (before.faststart) {
    if (resolvedOut !== path.resolve(inputPath)) {
      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      fs.copyFileSync(inputPath, resolvedOut);
    }
    return { ok: true, alreadyFaststart: true, path: resolvedOut, atoms: before.atoms };
  }
  if (resolvedOut === path.resolve(inputPath)) {
    throw new Error("Refusing to overwrite original video in-place; specify a separate output path.");
  }
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  execFileSync("ffmpeg", ["-y", "-v", "error", "-i", inputPath, "-c", "copy", "-movflags", "+faststart", resolvedOut], {
    stdio: "pipe",
  });
  const after = inspectMp4Atoms(resolvedOut);
  if (!after.faststart) {
    throw new Error(`Remuxed file still does not have moov before mdat: ${resolvedOut}`);
  }
  return { ok: true, alreadyFaststart: false, remuxed: true, path: resolvedOut, atoms: after.atoms };
}

/**
 * Calculate X/Twitter weighted character length (URLs count as 23, ASCII < U+1100 counts as 1, others as 2).
 */
export function xWeightedLength(text) {
  const s = String(text || "");
  const urls = s.match(/https?:\/\/\S+/g) || [];
  const rest = s.replace(/https?:\/\/\S+/g, "");
  let weight = urls.length * 23;
  for (const ch of rest) {
    weight += ch.codePointAt(0) < 0x1100 ? 1 : 2;
  }
  return weight;
}

/**
 * Calculate Xiaohongshu title weighted length (ASCII counts as 0.5, non-ASCII counts as 1).
 */
export function xhsTitleLength(title) {
  let len = 0;
  for (const ch of String(title || "")) {
    len += ch.codePointAt(0) <= 0x7f ? 0.5 : 1;
  }
  return len;
}

/**
 * Validate video path, platform character limits, and disallowed YouTube characters/URLs.
 */
export function validateCopyPackage(pkg) {
  const errors = [];
  const metrics = {};

  if (!pkg || typeof pkg !== "object") {
    return { ok: false, errors: ["Package must be a JSON object"], metrics };
  }
  if (!pkg.videoPath || !fs.existsSync(pkg.videoPath)) {
    errors.push(`videoPath missing or does not exist: ${pkg.videoPath || "(empty)"}`);
  } else {
    const atoms = inspectMp4Atoms(pkg.videoPath);
    metrics.faststart = atoms.faststart;
    if (!atoms.faststart) {
      errors.push(`videoPath is not faststart (moov is not before mdat): ${pkg.videoPath}`);
    }
  }

  if (pkg.coverPath && !fs.existsSync(pkg.coverPath)) {
    errors.push(`coverPath does not exist: ${pkg.coverPath}`);
  }

  // YouTube rules
  if ("youtubeTitle" in pkg || "youtubeDescription" in pkg || "youtubeAudience" in pkg) {
    const ytTitle = String(pkg.youtubeTitle || pkg.title || "");
    const ytDesc = String(pkg.youtubeDescription || "");
    metrics.youtubeTitleLength = [...ytTitle].length;
    metrics.youtubeDescriptionLength = [...ytDesc].length;
    if ([...ytTitle].length > 100) errors.push(`youtubeTitle exceeds 100 chars (${[...ytTitle].length}/100)`);
    if (!ytDesc.trim()) errors.push("youtubeDescription is required");
    if ([...ytDesc].length > 5000) errors.push(`youtubeDescription exceeds 5000 chars (${[...ytDesc].length}/5000)`);
    if (/[<>]/.test(ytTitle) || /[<>]/.test(ytDesc)) {
      errors.push("YouTube title/description must not contain '<' or '>' (use '→' instead of '->')");
    }
    if (BARE_URL_RE.test(ytDesc)) {
      errors.push("youtubeDescription must not contain URLs or bare domains for video-publisher");
    }
  }

  // Bilibili rules
  if ("bilibiliTitle" in pkg || "bilibiliDescription" in pkg) {
    const bTitle = String(pkg.bilibiliTitle || pkg.title || "");
    metrics.bilibiliTitleLength = [...bTitle].length;
    if ([...bTitle].length > 80) errors.push(`bilibiliTitle exceeds 80 chars (${[...bTitle].length}/80)`);
  }

  // Douyin rules
  if ("douyinTitle" in pkg) {
    const dTitle = String(pkg.douyinTitle || "");
    metrics.douyinTitleLength = [...dTitle].length;
    if ([...dTitle].length > 30) errors.push(`douyinTitle exceeds 30 chars (${[...dTitle].length}/30)`);
  }

  // Xiaohongshu rules
  if ("xhsTitle" in pkg || "xiaohongshuTitle" in pkg) {
    const xTitle = String(pkg.xhsTitle || pkg.xiaohongshuTitle || "");
    const w = xhsTitleLength(xTitle);
    metrics.xhsTitleWeightedLength = w;
    if (w > 20) errors.push(`xhsTitle exceeds 20 weighted chars (${w}/20)`);
  }

  // X / Twitter rules
  if ("text" in pkg && !("caption" in pkg)) {
    const w = xWeightedLength(pkg.text);
    metrics.xWeightedLength = w;
    if (!String(pkg.text || "").trim()) errors.push("X text is empty");
    if (!pkg.allowLongPost && w > 280) {
      errors.push(`X text exceeds standard 280 weighted chars (${w}/280); shorten text or set allowLongPost: true`);
    }
  }

  // TikTok rules
  if ("caption" in pkg) {
    const caption = String(pkg.caption || "").trim();
    const tags = Array.isArray(pkg.tags) ? pkg.tags.map((t) => `#${String(t).replace(/^#/, "")}`).join(" ") : "";
    const combined = tags ? `${caption}\n${tags}` : caption;
    metrics.tiktokCombinedLength = [...combined].length;
    if (!caption) errors.push("TikTok caption is empty");
    if ([...combined].length > 2200) {
      errors.push(`TikTok caption + tags exceeds 2200 chars (${[...combined].length}/2200)`);
    }
  }

  return { ok: errors.length === 0, errors, metrics };
}

function usage() {
  console.log(`Usage:
  prep-video.mjs faststart <input.mp4> <output.mp4>
  prep-video.mjs check-copy <package.json>`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg1, arg2] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h") {
    usage();
    process.exit(0);
  }
  if (cmd === "faststart") {
    if (!arg1 || !arg2) {
      usage();
      process.exit(2);
    }
    const res = ensureFaststart(path.resolve(arg1), path.resolve(arg2));
    console.log(JSON.stringify(res, null, 2));
    process.exit(0);
  }
  if (cmd === "check-copy") {
    if (!arg1) {
      usage();
      process.exit(2);
    }
    const pkg = JSON.parse(fs.readFileSync(path.resolve(arg1), "utf8"));
    const res = validateCopyPackage(pkg);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  usage();
  process.exit(2);
}
