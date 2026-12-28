# 任务模板库校验清单（v2.4.0）

> 官方精选模板目录：`docs/templates/official-templates.json`（`dbflow.template-catalog/v1` · v1.0.0）
> 单一来源：`src/template-registry.js`（由 `scripts/check-templates.js --write` 生成 JSON，默认只读校验）
> 目录 SHA-256：`284c8dbecc26db5ece35911c12edee2f5c4f2793d6e21f03e51d5ae7a2f2fea0`

## 1. 底线与威胁模型

模板是**声明式配置**，不是可执行脚本。官方模板只从白名单步骤中选取，绝不引入远程执行代码类步骤；用户自定义模板在导入/使用前同样必须过同一套只读校验，校验过程只解析 JSON 与递归检查字符串/字段，**不会 eval、不会加载模块、不会执行任何步骤**。

明确拒绝的三类高风险步骤（即便引擎支持，也禁止出现在模板中）：

| 步骤 | 拒绝理由 |
| --- | --- |
| `power` | 系统休眠/关机/取消倒计时属于电源控制，不能被定时任务模板隐式触发 |
| `switchAccount` | 模板内硬编码账号 ID，跨设备导入会造成误切换 |
| `webhook` | 远程网络请求（外部回调、数据外发），违反「数据只落本机」与模板零远程代码底线 |

同时拒绝引擎白名单之外的任何 `type`（如 `script`/`eval`/`shell`/`exec`/`js`/`cdp` 等远程执行代码类步骤）。

## 2. 12 项校验清单

| # | 检查项 | 通过标准 | 自动校验 |
| --- | --- | --- | --- |
| 1 | 目录结构 | `version`/`schema`/`templates` 齐全，`templates` 非空且按 `id` 排序 | `checkCatalog()` |
| 2 | ID 规范与唯一性 | `^tpl-[a-z0-9-]{3,48}$`，全目录无重复 ID | `checkCatalog()` |
| 3 | 双语元数据 | 每个模板均有非空 `name`/`nameEn`/`desc`/`descEn`，长度受限；面板随语言热同步 | `checkTemplate({official:true})` |
| 4 | 分类标签 | `category ∈ daily/backup/theme/reminder/event/safety` | `checkTemplate()` |
| 5 | 引擎合法性 | 通过 `validateTask()`，错误数为 0 | `checkTemplate()` |
| 6 | 字段归一化往返 | `normalizeTask()` 后 `trigger`/`steps` 与声明逐字节一致，无夹带/静默丢弃字段 | `checkTemplate()` |
| 7 | 安全步骤白名单 | 仅 `noDisturb`/`sendMessage`/`captureAccount`/`applyTheme`/`syncSessions`/`wait`/`waitFor`/`condition`/`notify`/`openPanel`；`condition.then/else` 递归检查 | `checkStepAllowlist()` |
| 8 | 高风险步骤禁用 | `power`/`switchAccount`/`webhook` 一律拒绝 | `checkStepAllowlist()` |
| 9 | 可执行字段禁用 | 递归拒绝 `code`/`script`/`js`/`shell`/`cmd`/`exec`/`eval`/`fn`/`require`/`spawn`/`__proto__`/`constructor` 等 23 个键名 | `checkSafetyStrings()` |
| 10 | 代码片段与变量白名单 | 拒绝 `javascript:`、`<script`、`eval(`、`child_process`、`fetch(` 等 19 个危险片段；`{{...}}` 变量仅限 `date`/`time`/`weekday`/`task`/`account`/`lastResult` | `checkSafetyStrings()` |
| 11 | 规模上限 | 步骤 ≤ 12、模板文本总量 ≤ 8000 字符，避免超长提示词或嵌套炸弹 | `checkTemplate()` |
| 12 | 默认停用与预览 | `saveFromTemplate()` 强制 `enabled=false` 且创建前再跑一次官方校验；面板「预览」展示归一化步骤后才可「使用」；导入仍走预览 diff + 默认停用 | `automation.js` / 面板 / E2E |

## 3. 本机离线验签与复检

```bash
# 校验代码目录与官方 JSON 逐字节一致、逐条跑 12 项清单（CI 与发版构建均执行）
node scripts/check-templates.js --print

# 仅在正式修改官方模板目录后重新生成 official-templates.json
node scripts/check-templates.js --write

# 行为级测试（12 项含恶意模板拒绝用例）+ 全量 mock E2E [32] 组
node test/test-v240.js
```

面板路径：**自动化 → 模板库 → 预览 / 使用**；服务端只读接口：`POST /api/automations` 的 `action: templates | template-preview | template-check | template-save`。`template-check` 仅返回 `{ok, errors, warnings}`，不落库、不执行。

## 4. 新增官方模板流程

1. 在 `src/template-registry.js` 的 `OFFICIAL_CATALOG` 增加条目，补齐中英名称/描述、分类、触发与白名单步骤；
2. 运行 `node scripts/check-templates.js --write --print` 更新 JSON 并获取新 SHA-256；
3. 更新本文件头部 SHA 与 `docs/releases/`、CHANGELOG；
4. 运行 `node test/test-v240.js` 与全量 E2E，确认清单 12 项全过后再提交。
