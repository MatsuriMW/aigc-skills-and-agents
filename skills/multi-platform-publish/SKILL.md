---
name: multi-platform-publish
description: "触发词：多平台发布、一键发视频、一键分发、发 B 站、发 YouTube、发推特、发 TikTok、发抖音、发小红书、multi-platform-publish。一键多平台视频发布工作流（B站、YouTube、推特/X、TikTok、抖音、小红书）：自动按中英语言匹配视频与对应封面比例、校验与无损封装 MP4 faststart、用 dbskill 过稿排雷、检查 YouTube 简介禁符，并通过 Ego Lite 准备所有平台草稿（默认停在最终发布按钮前，确认后才单次发布）。"
license: CC-BY-NC-SA-4.0
---

# 多平台视频发布工作流（Multi-Platform Publish）

基于 `ego-browser`（Ego Lite）+ `video-publisher` 编排跨平台视频分发，把「资产分流、无损 `faststart`、文案排雷、多平台草稿准备、人工拍板后单次发布」固化成可复用流程。

**前置依赖**：
- `Ego Lite`（`ego-browser` CLI）：用于操作浏览器标签页与登录态
- `Node.js ≥ 18` 与 `ffmpeg`（`prep-video.mjs` 无损检查 / 重封装 `faststart`）
- 可选第三方 skill [`oil-oil/video-publisher-skill`](https://github.com/oil-oil/video-publisher-skill)（MIT，负责 B 站 / YouTube / 抖音 / 小红书 / 视频号；X 与 TikTok 由本 skill 自带脚本驱动）
- 可选 `dbskill`：发前审标题、封面文案与平台违禁词

> [!IMPORTANT]
> 默认模式永远只到 **草稿就绪（STOP before Publish）**。只有用户在当前对话明确授权最终发布到具体平台后，才允许解除页面发布按钮守卫并**仅点击一次**最终发布。

---

## 一、中英版本与封面严格映射

严禁把中文封面配给英文视频，或把英文封面配给中文视频。默认按以下语言版本分流（除非用户在本次任务中明确要求改发其他版本）：

- **发中文版视频 + 中文文案**：**推特 / X、B 站、小红书、抖音**（以及微信视频号）
- **发英文版视频 + 英文文案**：**YouTube、TikTok**

> [!WARNING]
> **缺少英文版时的确认门禁**：如果目标平台包含 YouTube 或 TikTok，但当前目录只找到中文版成片、还没有英文版视频（或缺少英文封面），**必须先停下来向用户确认**（不要静默用中文版顶替，也不要静默跳过），问清用户是要「先只发中文平台 / 等英文版做完再发 / 还是这次破例改发中文版」。

| 平台 | 执行通道 | 视频语言版本 | 封面要求 |
|---|---|---|---|
| **B 站** (`bilibili`) | `video-publisher` | **中文版**（`*-faststart.mp4`） | **中文封面**：`4:3`（首页主封面）+ `16:9`（个人空间） |
| **抖音** (`douyin`) | `video-publisher` | **中文版**（`*-faststart.mp4`） | **中文封面**：`3:4` + `4:3` |
| **小红书** (`xiaohongshu`) | `video-publisher` | **中文版**（`*-faststart.mp4`） | **中文封面**：`3:4` |
| **视频号** (`wechat_channels`) | `video-publisher` | **中文版**（`*-faststart.mp4`） | **中文封面**：`3:4` + `4:3` |
| **推特 / X** | `scripts/publish-x.mjs` | **中文版**（默认，`*-faststart.mp4`） | 不单独上传封面；中文推文可带仓库/官网链接 |
| **YouTube** (`youtube`) | `video-publisher` | **英文版**（`*-faststart.mp4`） | **英文封面**：`16:9`（缩略图） |
| **TikTok** | `scripts/publish-tiktok.mjs` | **英文版**（`*-faststart.mp4`） | **英文封面**：可选 `3:4`（TikTok 个人主页竖版封面比例） |

> 注：`scripts/publish-x.mjs` 与 `scripts/publish-tiktok.mjs`（含 3:4 封面上传、引导浮层自动关闭及跳转 `tiktokstudio/content` 回执核对）均已完成真实账号页面实测验证。

---

## 二、标准发布流程

### 1. 文案与风控过稿
- 先结合 `dbskill`（如 `dbs-title-cover-intro`、`dbs-content-risk-check`、`dbs-speak-human`）拟定并审查各平台标题、简介和标签：
  - **小红书 / 抖音 / 视频号**：不放外链、微信号或站外导流词；小红书标题加权长度（ASCII 算 `0.5`，其他算 `1`）`≤ 20`；抖音标题 `≤ 30`。
  - **YouTube**：简介中**严禁包含 `<` / `>`（如 `->` 必须写成 `→`）和网页 URL / 裸域名**（`video-publisher` 会校验拦截，如需放 GitHub/Discord 链接可在确认发布前手动贴入）。
  - **X / Twitter**：普通推文加权长度（任意 URL 固定按 `23` 计，ASCII `1`，中文等非 ASCII `2`）建议 `≤ 280`；超过 140 秒（`2:20`）的视频需账号支持长视频权限。

### 2. 视频 `faststart` 检查与包校验
永远保留原始渲染成片不动，将重封装输出到 `publish/` 目录：

```bash
# 按安装目录调整（如使用 skillshare，一般位于 ~/.config/skillshare/skills/aigc/...）
SKILL_DIR="${SKILL_DIR:-$HOME/.claude/skills/multi-platform-publish}"

# 1) 检查并在需要时无损重封装（moov 原子前置，防止小红书/抖音报错）
node "$SKILL_DIR/scripts/prep-video.mjs" faststart /path/to/film.mp4 /path/to/publish/film-faststart.mp4

# 2) 校验各平台 JSON 包与文案限制
node "$SKILL_DIR/scripts/prep-video.mjs" check-copy /path/to/publish/pkg.json

# 3) 跑 YouTube 前先确认本地 youtube.mjs 兼容补丁仍在（防止上游更新覆盖；可用 VIDEO_PUBLISHER_DIR 指定目录）
node "$SKILL_DIR/scripts/check-upstream.mjs"
```

### 3. 准备各平台草稿（停在最终按钮前）

**B 站 / YouTube / 抖音 / 小红书 / 视频号**（交由 `video-publisher`，不同视频包按顺序执行，务必加 `--no-cleanup-stale-spaces` 保留已有草稿窗口）：

```bash
VP_DIR="${VP_DIR:-$HOME/.claude/skills/video-publisher}"
"$VP_DIR/scripts/run-safe-platforms.sh" /path/to/pkg-bilibili-zh.json <suffix> bilibili --confirm-original-rights --no-cleanup-stale-spaces
"$VP_DIR/scripts/run-safe-platforms.sh" /path/to/pkg-youtube-en.json <suffix> youtube --no-cleanup-stale-spaces
```

**X / Twitter**：

```bash
node "$SKILL_DIR/scripts/publish-x.mjs" draft --package /path/to/x.json --screenshot /tmp/x-draft.png
```

**TikTok**：

```bash
node "$SKILL_DIR/scripts/publish-tiktok.mjs" draft --package /path/to/tiktok.json --screenshot /tmp/tiktok-draft.png
```

### 4. 用户明确确认后执行最终发布

拿到用户明确指令（如「B 站、YouTube、X 和 TikTok 都发出去吧」）后：
- **B 站 / YouTube**：按 `video-publisher/SKILL.md` 最终发布分支先 `--inspect-only` 复核 `READY`，在对应空间调用 `window.__VIDEO_PUBLISHER_FINAL_GUARD__?.releaseForConfirmedPublish?.()` 后点击最终按钮**一次**并核对回执。
- **X / Twitter**：
  ```bash
  node "$SKILL_DIR/scripts/publish-x.mjs" publish --space-id <id> --expect-text "<前十几个字>" --confirm-publish --screenshot /tmp/x-published.png
  ```
- **TikTok**：
  ```bash
  node "$SKILL_DIR/scripts/publish-tiktok.mjs" publish --space-id <id> --expect-caption "<前十几个字>" --confirm-publish --screenshot /tmp/tiktok-published.png
  ```

---

## 三、安全红线

1. 遇到未登录、滑块、验证码或手机二次验证时，立刻停止该平台并调用 `task.handOff()` 交给用户处理，绝不尝试绕过。
2. 禁止在用户未接管或出错时调用 `finish()`；只有在确认发送成功并拿到回执后才关闭空间。
3. 不在小红书、抖音做后台数据定时抓取或批量重复传同一条视频。
4. 先用 `node --test "$SKILL_DIR/scripts/tests/multi-platform-publish.test.mjs"` 做离线回归验证。
