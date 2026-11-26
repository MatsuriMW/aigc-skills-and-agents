import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { inspectMp4Atoms, validateCopyPackage, xWeightedLength } from "../prep-video.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(DIR, "..");
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "mpp-test-"));

after(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function makeMp4(filename, boxTypes) {
  const chunks = boxTypes.map((type) => {
    const buf = Buffer.alloc(16, 0);
    buf.writeUInt32BE(16, 0);
    buf.write(type, 4, 4, "ascii");
    return buf;
  });
  const outPath = path.join(TMP_DIR, filename);
  fs.writeFileSync(outPath, Buffer.concat(chunks));
  return outPath;
}

const FAST_MP4 = makeMp4("fast.mp4", ["ftyp", "moov", "mdat"]);
const TRAILING_MP4 = makeMp4("trailing.mp4", ["ftyp", "mdat", "moov"]);

test("detects faststart vs trailing moov MP4 atoms", () => {
  const fast = inspectMp4Atoms(FAST_MP4);
  assert.equal(fast.faststart, true);
  assert.deepEqual(
    fast.atoms.map((a) => a.type),
    ["ftyp", "moov", "mdat"],
  );

  const trailing = inspectMp4Atoms(TRAILING_MP4);
  assert.equal(trailing.faststart, false);
  assert.deepEqual(
    trailing.atoms.map((a) => a.type),
    ["ftyp", "mdat", "moov"],
  );
});

test("rejects non-faststart video, angle brackets, and URLs in YouTube description", () => {
  const nonFast = validateCopyPackage({
    videoPath: TRAILING_MP4,
    youtubeTitle: "Test Video",
    youtubeDescription: "Clean description without brackets or links",
    youtubeAudience: "not_made_for_kids",
  });
  assert.equal(nonFast.ok, false);
  assert.ok(nonFast.errors.some((e) => e.includes("not faststart")));

  const badBracket = validateCopyPackage({
    videoPath: FAST_MP4,
    youtubeTitle: "Test Video",
    youtubeDescription: "Go to Settings -> Plugins",
    youtubeAudience: "not_made_for_kids",
  });
  assert.equal(badBracket.ok, false);
  assert.ok(badBracket.errors.some((e) => e.includes("'<' or '>'")));

  const badUrl = validateCopyPackage({
    videoPath: FAST_MP4,
    youtubeTitle: "Test Video",
    youtubeDescription: "Repo: https://example.com/demo-repo",
    youtubeAudience: "not_made_for_kids",
  });
  assert.equal(badUrl.ok, false);
  assert.ok(badUrl.errors.some((e) => e.includes("must not contain URLs")));
});

test("accepts clean YouTube & X packages and computes exact X weighted length", () => {
  const ytRes = validateCopyPackage({
    videoPath: FAST_MP4,
    youtubeTitle: "Demo Product Launch",
    youtubeDescription: "Go to Settings → Plugins to enable the workflow.",
    youtubeAudience: "not_made_for_kids",
  });
  assert.equal(ytRes.ok, true, ytRes.errors.join("; "));

  const xText = "你好 https://example.com/abc";
  assert.equal(xWeightedLength(xText), 28);

  const xRes = validateCopyPackage({
    videoPath: FAST_MP4,
    text: xText,
  });
  assert.equal(xRes.ok, true, xRes.errors.join("; "));
});

test("check-upstream.mjs distinguishes patched vs unpatched youtube.mjs fixtures", () => {
  const patchedPath = path.join(TMP_DIR, "youtube-patched.mjs");
  const unpatchedPath = path.join(TMP_DIR, "youtube-unpatched.mjs");
  fs.writeFileSync(
    patchedPath,
    'const radio = "VIDEO_PAID_PRODUCT_PLACEMENT_NO";\nconst re = /data:image\\/(jpeg|png|webp);base64/i;\n',
  );
  fs.writeFileSync(unpatchedPath, 'const radio = "OLD";\nconst re = /^https?:/i;\n');

  const okOut = execFileSync("node", [path.join(SCRIPTS_DIR, "check-upstream.mjs"), patchedPath], {
    encoding: "utf8",
  });
  const okParsed = JSON.parse(okOut);
  assert.equal(okParsed.ok, true);
  assert.equal(okParsed.checks.paidPromotionRadioSupport, true);
  assert.equal(okParsed.checks.dataImageThumbnailPreviewSupport, true);

  let failOut = "";
  let failCode = 0;
  try {
    execFileSync("node", [path.join(SCRIPTS_DIR, "check-upstream.mjs"), unpatchedPath], { encoding: "utf8" });
  } catch (err) {
    failCode = err.status;
    failOut = err.stdout;
  }
  assert.notEqual(failCode, 0);
  const failParsed = JSON.parse(failOut);
  assert.equal(failParsed.ok, false);
  assert.equal(failParsed.checks.paidPromotionRadioSupport, false);
  assert.equal(failParsed.checks.dataImageThumbnailPreviewSupport, false);
});

test("all script CLIs respond cleanly to --help", () => {
  for (const name of ["prep-video.mjs", "publish-x.mjs", "publish-tiktok.mjs"]) {
    const out = execFileSync("node", [path.join(SCRIPTS_DIR, name), "--help"], { encoding: "utf8" });
    assert.ok(out.includes("Usage:"));
  }
});
