# 发布到 GitHub 指南

## 已发布状态（2026-12-21）

- 仓库：**https://github.com/GitHub360A/dbflow**（**public 公开仓库**，默认分支 `main`，MIT 许可证）
- 主页：https://github.com/GitHub360A/dbflow · 在线发布页地址与访问凭据保存在本机 `USER_PREFERENCES.md`（不写入仓库、不在 GitHub 页面展示）
- 仓库简介：豆Flow（DBFlow）—— 豆包桌面端自动化控制台：CDP 注入（免打扰授权 / 账号 / 主题 / 会话 / 模型 / 自动化 / 电脑），Windows 绿色便携版，MIT
- Releases：**https://github.com/GitHub360A/dbflow/releases**
- 发布页（当前线上 v1.9.3）：地址与凭据见本机 `USER_PREFERENCES.md`（不在 GitHub 页面展示）

| Tag / Release | 安装包附件 | 大小（字节） |
|---|---|---|
| v1.9.3 | DBFlow-Portable-1.9.3.zip | 35,583,714 |
| v1.9.2 | DBFlow-Portable-1.9.2.zip | 35,637,760 |
| v1.9.1 | DBFlow-Portable-1.9.1.zip | 35,628,365 |
| v1.8.6 | DBFlow-Portable-1.8.6.zip | 35,466,581 |
| v1.8.5 | DBFlow-Portable-1.8.5.zip | 35,463,579 |
| v1.8.4 | DBFlow-Portable-1.8.4.zip | 35,459,846 |
| v1.8.3 | DBFlow-Portable-1.8.3.zip | 35,457,029 |
| v1.8.2 | DBFlow-Portable-1.8.2.zip | 35,452,520 |
| v1.8.1 | DBFlow-Portable-1.8.1.zip | 35,453,872 |
| v1.8.0 | DBFlow-Portable-1.8.0.zip | 35,453,762 |
| v1.7.5 | DBFlow-Portable-1.7.5.zip | 35,429,809 |
| v1.7.4 | DBFlow-Portable-1.7.4.zip | 35,425,260 |
| v1.7.3 | DBFlow-Portable-1.7.3.zip | 35,424,519 |
| v1.7.2 | DBFlow-Portable-1.7.2.zip | 35,423,801 |
| v1.7.1 | DBFlow-Portable-1.7.1.zip | 35,423,009 |
| v1.7.0 | DBFlow-Portable-1.7.0.zip | 35,413,835 |
| v1.6.2 | DBFlow-Portable-1.6.2.zip | 35,342,842 |
| v1.6.1 | DBFlow-Portable-1.6.1.zip | 35,347,338 |
| v1.6.0 | DBFlow-Portable-1.6.0.zip | 35,345,772 |
| v1.5.0 | DBFlow-Portable-1.5.0.zip | 35,343,269 |
| v1.4.0 | DBFlow-Portable-1.4.0.zip | 35,340,155 |
| v1.3.0 | DBFlow-Portable-1.3.0.zip | 35,338,122 |
| v1.2.0 | DBFlow-Portable-1.2.0.zip | 35,335,570 |
| v1.1.0 | DBFlow-Portable-1.1.0.zip | 35,330,294 |
| v1.0.0 | DBFlow-Portable-1.0.0.zip | 35,326,912 |

后续版本的发布步骤见下方章节；历史版本均保留，不删除。

## 一、远程仓库与推送

仓库已关联 `origin`（`https://github.com/GitHub360A/dbflow.git`），所有版本安装包、文档和脚本都在版本库内，**随时可以推送**。

```bash
git push origin main
git push origin v1.9.3
```

> 仓库里 `release/*.zip` 每个约 34 MB，4 个共约 141 MB。GitHub 单文件限制 100 MB，这些包都符合；若后续版本继续累积想瘦身，可改用 GitHub Releases 管理安装包（见下文），仓库内只保留 `SHA256SUMS` 与 release notes。

## 二、按版本打 Tag + GitHub Release

每个版本建议单独建 Release，安装包从 `release/` 上传：

```bash
# 版本 tag
git tag -a v1.3.0 -m "v1.3.0: 增强按任务自动开启"
git push origin v1.3.0

# 用 GitHub CLI 创建 Release 并附加安装包（推荐）
gh release create v1.3.0 release/DBFlow-Portable-1.3.0.zip \
  --title "v1.3.0 — 增强按任务自动开启" \
  --notes-file docs/releases/v1.3.0.md
```

> 历史版本同理：`docs/releases/v1.0.0.md` ~ `v1.3.0.md` 可直接作为各版本 Release 的说明正文；`release/SHA256SUMS` 可作为校验附件一起上传。

## 三、文档索引

| 文件 | 用途 |
|---|---|
| `README.md` | 主文档：安装、功能、用法、测试、校准、安全说明 |
| `CHANGELOG.md` | 全版本更新日志 |
| `docs/RELEASES.md` | 所有版本一览表（版本、大小、SHA-256、发布日期） |
| `docs/releases/vX.Y.Z.md` | 单版本 Release Notes（可直接贴到 GitHub Release） |
| `docs/GITHUB_PUBLISH.md` | 本文件 |
| `release/SHA256SUMS` | 所有安装包 SHA-256 校验清单 |
| `docs/GITHUB_CHANNEL_GUIDE.md` | 本机发布通道操作指南（推送 / Tag / Release / 附件 / 校验） |
| `USER_PREFERENCES.md` | 本机协作约定（不随仓库提交；含下载链接与保留历史版本要求） |

## 四、发布前检查清单

- [ ] `package.json` 版本号与 `src/inject.js` 的 `VERSION` 一致
- [ ] `bash scripts/build-win-portable.sh` 构建出对应版本 ZIP，且旧版本 ZIP 未被删除
- [ ] `node test/run-mock-test.js` 全部通过
- [ ] 更新 `CHANGELOG.md`、`docs/RELEASES.md`、`docs/releases/vX.Y.Z.md`
- [ ] 更新 `release/SHA256SUMS`
- [ ] 更新站点 `index.html` 与 `version.json`（如发布页也同步上线）
- [ ] `git add -A && git commit && git push`

## 五、关于发布页与凭据

- 发布页地址与 `sharecode` 访问凭据仅保存在本机 `USER_PREFERENCES.md`（已从公开仓库移除并加入 `.gitignore`），GitHub 页面不展示该地址与旧称文字。
- 发布通道与本机操作步骤见 [`docs/GITHUB_CHANNEL_GUIDE.md`](GITHUB_CHANNEL_GUIDE.md)。
- 测试环境依赖 Chromium（`test/run-mock-test.js`）；CI 中需先安装 Chromium，或提供 `CHROMIUM` 环境变量指定路径。

## 六、许可证

本仓库已采用 MIT 许可证，根目录 `LICENSE` 随绿色版 ZIP 一并分发。
