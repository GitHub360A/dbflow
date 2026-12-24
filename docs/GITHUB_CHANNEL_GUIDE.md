# 本机发布通道操作指南（给豆包 / 自动化助手）

> ⚠️ **2026-12-24 起本文下方「gh.exe / gh API」历史通道全部废弃，禁止执行。**
> 现行唯一规范（有分歧以该文件为准）：`E:\光猫\GitHub推送_通用指令.md`。摘要：
> 1. remote 固定 `git@github.com:GitHub360A/dbflow.git`，**一律 SSH 推送，禁 https 推、禁调用任何 `gh.exe`、禁 `gh auth login` / `gh auth setup-git`**（会写回失效 `gho_` token 并劫持 `credential.https://github.com.helper` 导致 401）。
> 2. 开工前三自检：`ssh -T git@github.com`（期望 `Hi GitHub360A!`）、`Resolve-DnsName github.com`（期望 `140.82.112.3`）、`git ls-remote --heads origin`（exit 0）。密钥固定 `C:\Users\admin\.ssh\github_ed25519`，config 指向 `ssh.github.com:443`，不新建 key、不改 config。
> 3. 若 `credential.https://github.com.helper` 指向任何 `*.exe`，改回 `manager` 并设 `credential.credentialStore=wincred`。若 DNS 解析成 `20.6.7.17` 等假 IP，由用户本人以管理员权限跑 `C:\Users\admin\gh_hosts_fix.ps1`（UAC 不得代点）。
> 4. 写权限验证必须真实推临时分支 `_ssh_write_test` 后删除，`push --dry-run` 与 API 权限均不算数；严禁提交 PAT/token/keystore/key.properties/签名文件，严禁 force push 到 main。
> 5. 远端与本地出现同内容不同 SHA 的平行历史（`fetch first`）时，确认树一致后用 `git merge -s ours origin/main` 合入再正常推送；GitHub Release 走网页或 Actions 工作流创建，不调用本地 `gh.exe`。
>
> 以下为 2026-12-24 之前的历史记录，仅供考古，勿照做。

## 1. 本机环境与凭据（已就绪）

| 项目 | 值 |
|---|---|
| 工作区 | `E:\workbuddy\Doubaodaddy`（Git Bash 路径 `/e/workbuddy/Doubaodaddy`） |
| 远端仓库 | `https://github.com/GitHub360A/dbflow.git`（public，默认分支 `main`） |
| 本机 `gh` CLI | `E:\workbuddy\DevTools\gh\bin\gh.exe`（Git Bash：`/e/workbuddy/DevTools/gh/bin/gh.exe`） |
| 登录账号 | `GitHub360A`（凭据存在系统 keyring；`gh auth status` 显示 `repo` / `gist` / `read:org` 权限） |
| 备用推送脚本 | `scripts/gh-api-push.js`（`git push` 被代理阻断时走 `gh api`） |
| git 配置 | 已装 `http.version=HTTP/1.1`、`http.postBuffer` 放大、remote `origin` 已指向上述仓库 |

自检命令（Git Bash）：

```bash
GH="/e/workbuddy/DevTools/gh/bin/gh.exe"
"$GH" auth status                                                # 应显示 Logged in to github.com account GitHub360A
"$GH" repo view GitHub360A/dbflow --json name,visibility,url     # public / main
git -C /e/workbuddy/Doubaodaddy remote -v                        # origin -> GitHub360A/dbflow.git
```

## 2. 发布通道原理

有两条等价通道，最终都落到 `GitHub360A/dbflow` 的 `main`、Tag 与 Release：

1. **标准 Git 通道**：本机 `git commit` 后 `git push origin main`。
2. **gh API 通道（备用）**：本机 `gh.exe` 已登录，脚本 `node scripts/gh-api-push.js` 会把 `base..HEAD` 的本地提交逐个用 REST API 写入远端：
   - `POST /repos/GitHub360A/dbflow/git/blobs` 上传新增/修改文件的 blob（改名复用旧 blob）；
   - `POST /repos/GitHub360A/dbflow/git/trees`（`base_tree` + 变更条目）建树；
   - `POST /repos/GitHub360A/dbflow/git/commits` 建提交（保留作者/时间/说明）；
   - `PATCH /repos/GitHub360A/dbflow/git/refs/heads/main` 更新分支。

> 本机网络经过代理，`git push` 偶尔报 `502` / `SSL reset`。先重试一次 `git push origin main`；仍失败就改用通道 2。

## 3. 把本地改动推到 GitHub（最常用）

```bash
cd /e/workbuddy/Doubaodaddy
node test/test-v193.js            # 至少跑与本次改动相关的测试
git add -A
git commit -m "说明这次改了什么"
git push origin main              # 通道 1；失败时转下一条
```

通道 2（`git push` 失败时）：

```bash
BASE=$(git rev-parse origin/main)   # 必须是 40 位完整 SHA（不要传短 SHA）
node scripts/gh-api-push.js "$BASE"
```

推送后对齐并核验：

```bash
git fetch origin main && git reset --hard origin/main
"/e/workbuddy/DevTools/gh/bin/gh.exe" api repos/GitHub360A/dbflow/commits/main --jq '.sha[0:7] + " " + .commit.message'
```

## 4. 发一个新版本（Tag + Release + 安装包）

```bash
cd /e/workbuddy/Doubaodaddy
GH="/e/workbuddy/DevTools/gh/bin/gh.exe"
VER="1.9.4"
SHA=$(git rev-parse HEAD)   # 40 位

# 1) 打 tag（远端）
"$GH" api repos/GitHub360A/dbflow/git/refs -f ref="refs/tags/v$VER" -f sha="$SHA"

# 2) 建 Release 并上传便携包（说明直接取 docs/releases/v$VER.md）
"$GH" release create "v$VER" "release/DBFlow-Portable-$VER.zip" \
  -R GitHub360A/dbflow \
  --title "v$VER — 一句话说明" \
  --notes-file "docs/releases/v$VER.md"
```

查看 / 校验：

```bash
"$GH" release view "v$VER" -R GitHub360A/dbflow --json name,isDraft,assets \
  --jq '{name,isDraft,assets:[.assets[]|{name,size,digest}]}'
sha256sum release/DBFlow-Portable-$VER.zip   # 与附件 digest 及 release/SHA256SUMS 比对
```

## 5. 修改已有 Release 的标题 / 说明 / 附件

```bash
GH="/e/workbuddy/DevTools/gh/bin/gh.exe"
RID=$("$GH" api repos/GitHub360A/dbflow/releases/tags/v1.9.3 --jq '.id')

# 改标题或说明：准备 JSON（name / body 任选），再 PATCH
python - <<'PY'
import json
body = open('docs/releases/v1.9.3.md', encoding='utf-8').read()
json.dump({'name': 'v1.9.3 · DBFlow / 豆Flow / dbflow', 'body': body}, open('.rel-payload.json','w',encoding='utf-8'), ensure_ascii=False)
PY
"$GH" api --method PATCH "repos/GitHub360A/dbflow/releases/$RID" --input .rel-payload.json

# 列出附件（取资产 id 与文件名）
"$GH" api "repos/GitHub360A/dbflow/releases/tags/v1.9.3" --jq '.assets[] | [.id,.name,.size] | @tsv'

# 给附件改名（不用重新上传 35MB 包）
"$GH" api --method PATCH "repos/GitHub360A/dbflow/releases/assets/<assetId>" -f name="DBFlow-Portable-1.9.3.zip"
```

**替换小附件内容**（如 `SHA256SUMS`）：

```bash
# 先下载原文件（直接走 API，避免 release download 在大文件/代理下卡住）
"$GH" api -H "Accept: application/octet-stream" "repos/GitHub360A/dbflow/releases/assets/<assetId>" > /tmp/SHA256SUMS
# 修改后，上传时本地文件名必须与附件名完全一致，否则会新建一个附件
"$GH" release upload v1.3.0 /tmp/SHA256SUMS -R GitHub360A/dbflow --clobber
# 误建的附件可删除：
"$GH" api --method DELETE "repos/GitHub360A/dbflow/releases/assets/<多余assetId>"
```

## 6. 踩过的坑

- **`git push` 报 `CONNECT tunnel failed, response 502` / `SSL reset`**：重试；不行走通道 2（脚本纠正了短 SHA 报错：`base` 必须 40 位）。
- **`gh release download` 可能长时间无输出**（代理卡住）：小文件直接用 `gh api -H "Accept: application/octet-stream"` 取。
- **`gh release upload --clobber` 按文件名覆盖**：本地文件要叫 `SHA256SUMS` 才会覆盖同名附件，叫别的名字会新增附件。
- **`gh release create` / `PATCH` 后要回查**：确认 `isDraft=false`、附件 `size` 与 `digest:sha256:...` 和本地 `sha256sum` 一致。
- **不要在 GitHub 公开页面写旧称或额外修饰措辞**：公开文件里一律直接写名称（如 `v1.9.3 · DBFlow / 豆Flow / dbflow`），标题与正文只写名称和改动内容；旧称清单见本机 `USER_PREFERENCES.md`（该文件与 `dbflow-site/version.json` 已加入 `.gitignore`，不随仓库提交）；`src/server.js` 的更新源默认地址以 base64 保存，运行时解码。
- **发布内容检查**：推送前跑 `node test/test-v193.js`；它包含「可发布内容零旧称」扫描（历史迁移目录名以编码常量放行）。
- **历史资产不删除**：`release/` 下所有版本 ZIP 与 `release/SHA256SUMS` 全部保留；新版本只追加。
- **在线发布页**：由本机 `workbuddy_sites_deploy` 发布，站点目录 `dbflow-site/`；发布页链接与 `sharecode` 只保存在本机 `USER_PREFERENCES.md`，不在 GitHub 页面出现。

## 7. 给豆包的最短指令模板

> 在 `E:\workbuddy\Doubaodaddy` 把本地改动发布到 GitHub：跑相关测试 → `git add -A && git commit` → `git push origin main`；若 `git push` 失败就运行 `node scripts/gh-api-push.js "$(git rev-parse origin/main)"`（base 用 40 位完整 SHA）；推送后用 `E:\workbuddy\DevTools\gh\bin\gh.exe` 回查远端提交与 Release 附件。
