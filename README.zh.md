# H56 EvidenceGate MCP

Codegeist 2026 参赛 app：把 H56 证据驱动的资格门控内核以 MCP 工具形式暴露给 Rovo 与任意 MCP 兼容客户端。

- 赛道：Bonus — Best App with Atlassian MCP（`rovo:mcp` 模块）；主赛道 **Software Teams**（2026-12-04 表态，表单第 4 步确认字段名）
- 文档键：`P6_H56_MCP_APP_20261125`
- 状态：**v2.6.0 已部署 development（= v2.3.0 合同 + 观测日志）；F1–F3 + R1–R3 全部整改完成；Rovo 站内端到端四路径验收全 PASS，Forge 调用回执官方导出原件已归档；开口仅剩外部第三方接入**；2026-12-04 只读复核：34/34 复跑通过、源码四件（src/test/manifest/package）哈希与登记一致、网关实测可用
- 2026-12-05 追加：production 已由共享链接安装（`8835cb57-fb5f-4023-9e7b-77c924599128`）并在该环境实测两次（S-C01 `DECIDED/FEASIBLE`、S-B06 `REJECTED`）；装之前先卸载了 development 安装 `8c406017-…`，否则安装页报 `Installation already exists on this product`、Install 按钮不可用。回执见 `02_证据与回执/install_20261205/`
- 平台资格：部署回执原文 `not eligible for the Runs on Atlassian program`（v2.3.0、v2.6.0 各一次），因 `permissions.external.fetch` 走外部网关；对外材料不得声称 Runs on Atlassian。登记见 `02_证据与回执/REGISTER_RECORD.md` §十四
- 审计与整改记录：`02_证据与回执/CODEX_DEPLOY_AUDIT_20261125.md`、`CODEX_DEPLOY_REAUDIT_20261125.md`、`CODEX_V220_REAUDIT_20261125.md`；整改登记 `02_证据与回执/REGISTER_RECORD.md` §8-11；端到端验收 `02_证据与回执/rovo_e2e_20261125/E2E_ACCEPTANCE.md`（含 Forge 官方日志导出原件）

## 工具清单（3 个，实测通过）

| 工具 | actionVerb | 作用 |
|---|---|---|
| `list-scenarios` | GET | 列出内核已登记的 6 个评估场景（id/标题/注册结果/示例请求） |
| `evaluate-eligibility` | GET | 对 `{scenario_id, request}` 跑证据门控；响应经**回执合同校验**后才输出 `status:ok` |
| `kernel-self-check` | GET | **网关健康探测**：网关后面内核自报的就绪状态（不构成对远端源码身份的独立证明） |

## evaluate-eligibility 响应合同（2026-11-25 实测 6 场景 + 内核 contracts.py 固化）

工具层在返回 `status:ok` 前强制校验（`validateEvaluatePayload`）。合同常量以内核源码为唯一依据（`offline_qualification_v1/contracts.py` 本地副本 `C:\x0\base\h56\` 逐行核对）：`:11 GRADE`、`:30-33 BOUNDARY/ALIASES`、`:156-159 validate_boundary`、`:192 grade 校验`。

| 校验 | 规则 | 失败行为 |
|---|---|---|
| 网关 ok 标志 | `body.ok` **严格 === true**（字符串 "false" 或其他真值不算成功，R2） | error |
| 场景回显一致 | `body.scenario.scenario_id` 必须等于请求的 `scenario_id` | error |
| status 枚举 | 只接受实测枚举 `DECIDED` / `REJECTED` | error |
| DECIDED 判定枚举 | `decision` ∈ {FEASIBLE, INFEASIBLE, DEFER, NEED_MORE_EVIDENCE}（内核 ALIASES 键，R2） | error（如 PAY_NOW） |
| DECIDED 证据等级 | `evidence_grade` 必须恒等于 `SYNTHETIC_ONLY`（内核 GRADE 常量，R2） | error（如 REAL_HOST_VERIFIED） |
| DECIDED 回执 | 必须带 `decision_id`、`semantic_sha256`（64-hex）、`native_calls`（≥0 整数） | error |
| REJECTED 回执 | **存在性判断不依赖真值**：仅「字段缺省」或「显式 null」视为缺席（null + `input_rejection` 注记返回）；其余任何值——包括 `0`、`false`、空字符串——均视为存在，与「未创建判定」矛盾 → 具名 error，绝不静默抹 null（R3 + v2.2.0 复审残余） | error（存在时） |
| REJECTED 前提 | `reason` 必须存在 | error |
| 候选边界合同（R1） | `boundary` 出现的布尔字段必须严格符合内核合同：`authority_granted=false`、`execution_permitted=false`、`candidate_planning_only=true`；任何一项反转 → 具名 `candidate boundary violation` error，**不降级 UNVERIFIED、不改写、不标 verified** | error |
| boundary 缺席/非布尔 | 允许 ok 但 `execution_authority.verified=false` + 具名 UNVERIFIED 注记，不推断授权 | 降级标注 |
| 语义警示 | 每次成功判定都附注：资格判定 ≠ 执行授权 | — |

## 实机联测结论（2026-11-25，对本机 Node 22 直连网关）

| # | 结论 | 证据 |
|---|---|---|
| 1 | cookie 流程可用：`GET /?sharecode=…` 取 `__wb_rsc`，随后带 Cookie 调 API | probe 实测 200 |
| 2 | `GET /api/kernel-status` → `kernel_ready:true`、`closure_members:139`、6 场景 | probe 实测 |
| 3 | `GET /api/scenarios` → 6 场景：S-B06/S-A01/S-B05/S-B01/S-B07/S-C01 | probe 实测 |
| 4 | `POST /api/evaluate` 请求体 `{scenario_id, request}`（snake_case）→ `ok:true` | probe 实测 |
| 5 | evaluate 响应含内联回执：`result.decision_id / semantic_sha256 / evidence_grade / native_calls(22)` | probe 实测 |
| 6 | **decision_id 非确定性**：同场景 3 次判定 3 个不同 id，每次判定是独立实例；无服务端回执查询端点（/api/receipt 实测 404）→ 回执以内联方式随判定返回 | 3 次对比实测 |
| 7 | `request` 文本仅用于选场景，不进证据、不参与计算（网关字段 `matched_by`/`user_text_role` 明示） | 响应字段实测 |
| 8 | 错误路径：坏 scenario_id → 网关 400，工具层返回结构化 error envelope | 实测 |
| 9 | **status 枚举实测**：全 6 场景只有 DECIDED（回执字段恒全）与 REJECTED（S-B06 `ENV_INPUT_REJECTED`，回执字段合法缺席，exit_code 20） | 6 场景全跑实测 |
| 10 | **boundary 恒在**：6 场景 result.boundary 均含三布尔字段（实测值全为 authority_granted:false / execution_permitted:false / candidate_planning_only:true） | 6 场景全跑实测 |

## 超时与资源保护（F3 整改）

- **总截止 45s**（覆盖会话 cookie + API 请求 + **完整正文读取**）；官方 Forge action 模块上限 55s（limits-invocation 页），留 10s 余量
- **单次调用 20s**：AbortController 计时器在**正文读取完成后**才清除（旧版收到响应头即清除，正文可无限挂起——已修）
- **响应体上限 2MB**：流式读取超限即取消并报错
- 限值经导出的 `_limits` 可在测试中缩放（零网络夹具用 600ms 计时器验证挂起正文会在时限内 abort）

## 架构（薄胶水，同 P5 Vibe Pay 模式）

```
Rovo agent / 任意 MCP 客户端
        │ OAuth 2.1
        ▼
Rovo MCP server  https://mcp.atlassian.com/forge/<appId>
        │
        ▼
Forge function（src/index.js，Node 22，薄胶水层）
        │ HTTPS + share-code cookie
        ▼
H56 演示网关 h56-qualification-gate.app.workbuddy.host
        │
        ▼
H56 内核（139 闭包，K0→K1→C1→C2，不复制进 Forge，判定始终内核原生）
```

内核本体不进 Forge（Forge 无 Python 运行时）；本 app 只是工具壳，所有判定由网关后面的内核计算。

## 本地开发

```bash
npm run lint                      # node --check src/index.js
node probe_gateway.js             # 集成探测（cookie 流程 + schema 快照）
node test/audit_fixes.test.js     # 零网络夹具 34 项（F1–F3 + R1–R3 及复审残余反例与对照全复现）
forge deploy                      # 登录后部署（app.id 由 forge register 生成）
```

## 已知待办

- [x] `/api/*` 端点与请求体 schema 对实机核验（2026-11-25 完成）
- [x] `forge register` → `deploy`（development v2.1.0）→ `install`（Jira，2026-11-25 完成）
- [x] F1–F3 审计整改 + 零网络夹具 + 实机复测（2026-11-25 完成）
- [x] 复审 R1–R3 整改（边界合同/枚举白名单/拒绝矛盾具名拒绝）+ 28 项夹具 + 全 6 场景实机复测（2026-11-25 完成，v2.2.0）
- [x] R3 残余整改（存在性判断去真值化，v2.3.0）
- [x] **Rovo 站内端到端验收**：agent 创建 + 3 工具发现 + 四路径实测（成功/不可行/输入拒绝/网络错误）全 PASS + Forge 官方调用日志导出归档（2026-11-25 完成，v2.6.0 生效；验收记录 `../../02_证据与回执/rovo_e2e_20261125/E2E_ACCEPTANCE.md`）
- [x] 2026-12-04 只读复核：`node test/audit_fixes.test.js` 34 passed / 0 failed；src/test/manifest/package/probe 五件 sha256 与登记一致；本 README 因本轮补登记改写，不参与源码一致性判定（见 `REGISTER_RECORD.md` §十四）
- [ ] `forge lint` 报 `1 issue found`（v2.3.0、v2.6.0 两次部署回执均出现），未定性；疑为 v2.0.0 遗留 `fetch.backend` 弃用条目，提交前跑一次 `forge lint` 取原文
- [ ] 外部 MCP 暴露开关（管理后台未见 Tools 标签；原因未知，站内链路验收后再排查，**不以 production 部署作为猜测性前置**）
- [ ] `app.rovo` metadata：官方要求 2027-01-05 起必须携带，deploy 前补入 manifest
- [ ] 缩略图 3:2、Project story、YouTube 演示视频（表单第 2/3 步）
