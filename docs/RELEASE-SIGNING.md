# 发布物签名与校验说明（v2.1.0 起）

DBFlow / 豆Flow 绿色版发布包同时提供 **SHA-256 校验和**与 **Ed25519 detached 签名**。全部实现基于 Node 内置 `crypto`，零第三方运行时依赖；签名算法与 minisign 同源（Ed25519），无需安装 GPG 或 minisign 即可生成与离线验证。

## 文件清单

| 文件 | 作用 | 是否入库 |
|---|---|---|
| `release/DBFlow-Portable-<版本>.zip` | Windows 绿色便携包 | 是（历史版本永久保留） |
| `release/SHA256SUMS` | 逐版追加的 SHA-256 清单 | 是（只追加） |
| `release/DBFlow-Portable-<版本>.zip.sig` | 该版本 detached 签名（含 SHA-256 与密钥指纹） | 是 |
| `release/DBFLOW-RELEASE-PUBKEY.pem` | 当前签名公钥（SPKI PEM） | 是 |
| `release/trusted-pubkeys/<指纹>.pem` | 历史公钥归档，换密钥后老版本仍可验签 | 是 |
| `%APPDATA%\DBFlow\release-signing-key.pem` | 签名私钥（0600） | **绝不入库** |

GitHub Release 会同步附带 `.zip.sig` 与 `DBFLOW-RELEASE-PUBKEY.pem`；CI 在每次 main/PR 推送时自动校验当前版本的 SHA256SUMS 与签名。

## 构建与签名

```bash
node scripts/version.js set <版本>
bash scripts/release-build.sh      # 校验版本 → 打包 → zip 完整性 → SHA256SUMS → 签名 → 验签
```

`scripts/sign-release.js` 在私钥不存在时于本机 `%APPDATA%\DBFlow\` 自动首次生成 Ed25519 密钥（0600），把公钥写入 `release/DBFLOW-RELEASE-PUBKEY.pem` 及 `release/trusted-pubkeys/<指纹>.pem`，再生成 `DBFlow-Portable-<版本>.zip.sig`。可用环境变量 `DBFLOW_RELEASE_KEY` 指定其它本机私钥路径；若私钥遗失，新生成的密钥会追加为新的历史公钥，旧版本签名仍可用归档公钥验证，但**丢失私钥的版本无法再补签**，请妥善备份私钥（不要上传到仓库或公开网络）。

签名文件格式（纯文本）：

```
DBFLOW-SIG-V1
algorithm: ed25519
sha256: <64位十六进制>
keyfp: <公钥 SPKI DER SHA-256 前 16 位>
signature: <64字节签名的 Base64>
```

## 下载者离线校验

需要 Node 22+（无任何 npm 依赖）：

```bash
node scripts/verify-release.js <版本>
```

或在解压后的包外执行等价的一步校验：

```bash
node -e "require('./src/release-verify').verifyRelease({version:'<版本>'})" 
```

`verifyRelease()` 会依次检查：包文件存在、`.sig` 与 `SHA256SUMS` 存在、文件 SHA-256 与 `SHA256SUMS` 一致、签名格式与密钥指纹合法、使用仓库内当前或历史公钥通过 Ed25519 验签。任一项失败即返回 `ok:false` 并给出具体原因（例如「文件 SHA-256 与签名内摘要不一致」或「Ed25519 签名验证失败（文件可能被篡改）」）。

## 安全边界与信任模型

- 公钥随源码与 Release 发布，用于验证「发布包自签名后未被篡改」；它不证明签名者身份，身份信任来自仓库与 Release 发布通道本身。
- 签名私钥只在本机生成和保存，仓库、CI、Release 资产中均不含私钥；CI 只做公钥验签，不需要任何签名密钥。
- 签名验证纯离线，不联网、不读用户数据、不启动守护或豆包。
- 如需改用 GPG / minisign 分发，可用相同公钥体系另附第三方签名，但不作为本项目的运行依赖。
