# DBFlow（豆Flow）· 长期偏好（用户明确要求，每次回复都必须遵守）

## 强制规则：对外命名统一

用户要求：产品对外统一使用 **DBFlow**（中文名 **豆Flow**，命令行 / 包名 / 脚本别名 `dbflow`）；README 与文档标题用 `DBFlow`，中文介绍首句写「豆Flow（DBFlow）」；不得再出现旧品牌词或其他旧叫法。

用户补充要求：**对外可见处（GitHub 仓库文件/路径、Release 标题与说明、Release 附件名、CHANGELOG/docs/站点）不得残留任何旧品牌字**。历史版本安装包、文档与 Release 仅做归档保留，文件名与文案中的旧品牌统一改写为 `DBFlow` / `dbflow`；代码中仅数据迁移所需的旧目录名以编码常量保存，不出现明文。

## 强制规则：每次回复结尾必须附下载链接

用户要求：**每次回答结束时，回复里都要带上下载链接**，不要让用户每次都重复提醒。

固定附带的链接（发布页访问凭据 `sharecode=EUEJPZPSTN` 不可省略）：

- 发布页（常青链接，始终指向线上最新版）：
  https://doubao-daddy-release.app.workbuddy.host/?sharecode=EUEJPZPSTN
- 主下载：
  https://doubao-daddy-release.app.workbuddy.host/downloads/DBFlow-Portable-<当前版本>.zip?sharecode=EUEJPZPSTN
- 备用下载：
  https://doubao-daddy-release.app.workbuddy.host/backup/DBFlow-Portable-<当前版本>.zip?sharecode=EUEJPZPSTN

其中 `<当前版本>` 取**线上发布页当前最新版本号**；如本地新版本尚未发布，链接指向线上现版本，并注明本地包待发布。
每次回复结束前自查：是否带了上述链接。

## 强制规则：每个版本都保留，发布物随时可推 GitHub

用户要求：**每个版本都要保留**（不要覆盖或删除历史版本安装包/文档），等到发布到 GitHub 时所有版本与相关文档都要齐全。

每次发新版本时必须同步维护：

1. `release/DBFlow-Portable-<新版本>.zip` 新包与旧包都留在 `release/`（历史归档保留不删除，文件名统一为 `DBFlow-Portable-<版本>.zip`；站点 `downloads/`、`backup/` 保留最近三版直链）。
2. `release/SHA256SUMS` 追加/更新全部版本校验值。
3. `CHANGELOG.md` 顶部追加新版本条目。
4. `docs/RELEASES.md` 版本总表追加新行；新增 `docs/releases/v<新版本>.md`（可直接作为 GitHub Release 说明）。
5. `docs/GITHUB_PUBLISH.md` 中的发布检查清单保持一致有效。
6. `README.md` 版本号、测试项数、目录结构同步更新。
7. 更新站点 `index.html` 与 `version.json`，保持可随时发布。

确保本地 Git 仓库提交完整，可随时 `git push`（remote / tag / GitHub Release 说明见 `docs/GITHUB_PUBLISH.md`）。
