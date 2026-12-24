# 本机发布通道操作指南（给豆包 / 自动化助手）

> **现行唯一规范（有分歧以其为准）：`E:\光猫\GitHub推送_通用指令.md`**，每次开工前先完整读一遍。
> 2026-12-24 起本机 `gh.exe` / `gh auth` / `gh api` / `https` 推送通道全部废弃，**禁止执行**；下方仅为现行 SSH 流程，不含任何历史禁止命令。

## 1. 本机环境与通道事实

| 项目 | 值 |
|---|---|
| 工作区 | `E:\workbuddy\Doubaodaddy`（Git Bash：`/e/workbuddy/Doubaodaddy`） |
| 远端仓库 | `git@github.com:GitHub360A/dbflow.git`（public，默认分支 `main`） |
| SSH 密钥 | `C:\Users\admin\.ssh\github_ed25519`（config 指向 `ssh.github.com:443`，不新建、不改） |
| hosts 固定 IP | `140.82.112.3 github.com`（修复脚本 `C:\Users\admin\gh_hosts_fix.ps1` 需管理员权限，**UAC 由用户本人确认，不得代点**） |
| https 凭据 | `credential.https://github.com.helper=manager`、`credential.credentialStore=wincred`；若指向任何 `*.exe` 立刻改回 `manager` |
| GitHub Actions | `.github/workflows/ci.yml`（测试绿灯）+ `.github/workflows/release.yml`（幂等补建 Release 与 zip 资产，使用 runner 内置令牌） |

开工前三条自检，任一不过先修、不硬推：

```bash
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new git@github.com   # 期望 Hi GitHub360A!
# PowerShell: Resolve-DnsName github.com                                     # 期望 140.82.112.3
git ls-remote --heads origin                                                 # 期望 exit 0
```

首次配通道或要确认写权限时，必须**真实推送临时分支再删除**（`push --dry-run` 与 API 权限都不算数）：

```bash
export GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'
git push origin HEAD:refs/heads/_ssh_write_test
git ls-remote --heads origin _ssh_write_test
git push origin --delete _ssh_write_test
```

## 2. 把本地改动推到 GitHub（最常用）

同一仓库可能有多个 Agent 并行修改，**提交前先核对现状，不假设只有自己在改**：

```bash
cd /e/workbuddy/Doubaodaddy
export GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'
git fetch origin
git status -sb
git log --oneline -5
```

看到不认识的提交先 `git show <sha>` 读 diff，确认无冲突再继续；**只 `git add` 自己的文件，禁止 `git add -A` 误带别人的改动**。

```bash
node test/test-v193.js                 # 对外文案与零旧称检查
node scripts/version.js check --release
git add <自己的文件>
git commit -m "说明这次改了什么"
git push origin main                   # 被拒只允许 git pull --rebase 后重推，严禁 force push
git status -sb                         # 确认本地 HEAD 与 origin/main 一致
```

远端与本地出现同内容不同 SHA 的平行历史（`! [rejected] (fetch first)`）时，先 `git diff --stat HEAD..origin/main` 核对文件树确无差异，再用 `git merge -s ours origin/main` 合入远端历史并正常推送，**绝不 force push**。

## 3. 发一个新版本（Tag + Release + 安装包）

```bash
cd /e/workbuddy/Doubaodaddy
export GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'

# 1) 版本单一来源 + 构建同步 + 全量测试（24 组分版本 + 204 项 mock E2E）
node scripts/version.js check --release
node scripts/build-inject.js --check
node test/test-v193.js

# 2) 打包与 SHA 追加（版本取 package.json，产物放 release/，历史版本全部保留）
bash scripts/release-build.sh

# 3) 文档、站点与真机升级完成后，提交并推送 main，再推 annotated tag
git fetch origin && git status -sb && git log --oneline -5
git add <本次自己的文件>
git commit -m "feat: v<版本> · 一句话说明"
git push origin main
git tag -a v<版本> HEAD -m "DBFlow v<版本> · 一句话说明"
git push origin refs/tags/v<版本>
```

**Release 自动创建**：`main` 推送会触发 `.github/workflows/release.yml`，在 runner 内用内置 `GITHUB_TOKEN`（`contents: write`）为最近 5 个 tag 幂等补齐缺失的 Release，并上传 `release/DBFlow-Portable-<版本>.zip`（标题与说明取自 `docs/releases/v<版本>.md`）。**不使用 PAT、不调用本机 `gh.exe`、不代点 UAC**。

核验（公开只读 API / 浏览器）：

```bash
curl -sS -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/GitHub360A/dbflow/releases/tags/v<版本>" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);(r.assets||[]).forEach(a=>console.log(a.name,a.size,a.digest))})"
sha256sum release/DBFlow-Portable-<版本>.zip    # 与 asset digest、release/SHA256SUMS 一致
```

若 Release 已在网页手工创建但缺附件，重推 `main` 会让工作流幂等补传，不重复建 Release。

## 4. 修改已有 Release 的标题 / 说明 / 附件

SSH 只能推代码与 tag，**不负责编辑 Release**；本机禁止 `gh.exe` 与 PAT。在 GitHub 网页编辑，或调整 `.github/workflows/release.yml` 后推 `main` 由 runner 内置令牌处理。历史资产一律不删除；`release/SHA256SUMS` 只追加。

## 5. 线上发布页

目录 `dbflow-site/`，由 `workbuddy_sites_deploy` 发布。**覆盖线上前须经用户当次明确同意**；若返回 `SITES_ACCOUNT_MISMATCH`（应用归属另一账号），按规则停止，不改参数重试、不新建应用、不换目录绕行，需用户切回原发布账号后再次明确要求发布。发布后核验 `version.json`（版本 / 大小 / SHA）、首页 title 与主备下载返回 200 且字节数一致。

## 6. 禁止事项与已知坑

1. 禁 `gh auth login` / `gh auth setup-git` / 任何 `gh.exe`、禁 https 推、禁把 `credential.helper` 指向第三方 exe；禁提交 PAT / token / keystore / key.properties / 签名文件，禁把 PAT 明文贴进对话、日志或 `%TEMP%`。
2. 禁 force push 到 main、禁删别人的分支、禁代点 UAC 弹窗；github.com 超时先查 DNS，解析成假 IP 由用户本人提权跑 hosts 修复脚本。
3. CI 的 `shell: bash` 默认带 `-e`：需汇总失败的 step 要 `set +e` 自行判断退出码，否则错误注解与 commit status 全被跳过。
4. Node 向管道写 stdout 全缓冲，异常退出会丢输出：不要用「没输出」推断「没执行」，把日志落文件或用 `tee`。
5. Windows runner 无交互桌面会话，依赖 `WScript.Shell` 建快捷方式的真机演练在 CI 中跳过，改用语法与静态校验；相关 commit status 需 `permissions: { contents: read, statuses: write }`。
6. GitHub 未认证 API 限流 60 次/小时，查 CI 注解前留意 `/rate_limit`；本地提交与推送走 SSH 不受影响。
7. 对外文案与公开页面零旧称、零额外修饰措辞、标题只用 `·`；推送前跑 `node test/test-v193.js`。

## 7. 给自动化助手的最短指令模板

> 在 `E:\workbuddy\Doubaodaddy` 推东西到 GitHub：先完整读 `E:\光猫\GitHub推送_通用指令.md`，跑三条自检与真实写权限验证；`git fetch` + `git status -sb` + `git log --oneline -5` 后只 add 自己的文件提交；一律 `git push origin main`（SSH），被拒只 `pull --rebase`，禁 force push、禁 `gh.exe`、禁 https 推、禁代点 UAC；tag 推送后由 `release.yml` 自动建 Release。
