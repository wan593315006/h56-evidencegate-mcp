# H56 EvidenceGate MCP

A Forge app for **Codegeist 2026** (Atlassian) that puts an evidence-based eligibility gate inside Rovo as three MCP tools. Built by Gen Wan, Independent Researcher.

Track: **Software Teams** · Bonus: **Best App with Atlassian MCP** (`rovo:mcp` module).
App id: `ari:cloud:ecosystem::app/66ad3c20-4bf4-4552-bcff-096a49168fe2`

---

## What it does

An agent asks whether a plan is eligible to proceed. The gate checks the request against registered evidence and returns a verdict with a receipt. The agent, not the gate, decides what to do next.

Three tools:

| Tool | What it returns |
|---|---|
| `list-scenarios` | The six evaluation scenarios registered in the kernel, with ids and sample requests |
| `evaluate-eligibility` | A verdict for one scenario: `DECIDED` or `REJECTED`, the decision enum, evidence grade, and an inline receipt (`decision_id`, `semantic_sha256`, `native_calls`) |
| `kernel-self-check` | Gateway health: kernel readiness, closure member count, and a probe decision |

**Eligibility is not authorization.** A `FEASIBLE` verdict means the candidate plan passed the evidence check. It does not grant permission to execute. The response envelope carries this distinction explicitly; callers that treat a passing verdict as authority are out of contract.

---

## Response contract

`evaluate-eligibility` validates the gateway payload before returning `status: ok`. Validation fails closed — a malformed or out-of-enum response becomes an error, never a partial success.

| Check | Rule |
|---|---|
| Gateway flag | `body.ok` strictly `=== true` |
| Scenario echo | `body.scenario.scenario_id` equals the requested `scenario_id` |
| Status enum | Only `DECIDED` / `REJECTED` |
| Decision enum | `FEASIBLE` / `INFEASIBLE` / `DEFER` / `NEED_MORE_EVIDENCE` |
| Evidence grade | Must equal `SYNTHETIC_ONLY` |
| Receipt fields | `decision_id`, 64-hex `semantic_sha256`, integer `native_calls` ≥ 0 |

`execution_authority` is passed through from the gateway envelope with a `verified` flag. When it is missing or its fields are not booleans, the tool returns `null` with `verified: false` and grade `UNVERIFIED` — it does not fill in defaults. `list-scenarios` and `kernel-self-check` do not carry this field.

---

## Architecture

Thin glue, deliberately:

```
Rovo agent
   └─ rovo:mcp module (3 tools)
        └─ Forge function (Node 22 runtime, 256 MB)
             └─ HTTPS → H56 qualification gateway
                  └─ H56 eligibility kernel (6 registered scenarios)
```

The Forge layer does not re-implement the kernel. It normalises arguments, calls the gateway over HTTPS with a deadline, validates the response against the contract above, and returns the envelope. The verdict is computed by the kernel, not by the agent and not by this app.

Call deadline is 55 s with an abort signal. The app logs tool name, scenario id, upstream HTTP status, gate status (and decision, when reached), elapsed milliseconds, and validation-failure reasons to the Forge platform log; the `request` text is never logged. It writes nothing to Forge storage — see [docs/privacy.html](docs/privacy.html).

---

## Install and try

Installation link is published on the Atlassian Codegeist 2026 submission page. If the sharing link has expired, install from source with the steps below using your own Atlassian API token. The app requires a Jira site where you are an administrator. Rovo lists the three tools under the app in Tools → Add tools; add them to an agent before asking it anything, because an agent with no tools attached answers from its own knowledge instead of calling the gate.

To try it locally you need the Forge CLI (`npm i -g @forge/cli`, Node 22.23+ or 24.22+) and an Atlassian API token:

```bash
forge login
forge deploy          # development environment
forge install --upgrade
```

`forge lint` reports one warning (`fetch.backend` deprecation, 0 errors). The migration to the `address:` form is scheduled after the competition; the current form is the one validated end to end.

---

## Status notes, stated plainly

- **Deployed to production** on 2026-12-04 13:30:27 UTC; the platform reports `Success`. See `forge deploy list` / `forge environments list` / `forge install list` in the submission package.
- **Installed and invoked in production on 2026-12-05.** The sharing link delivered production installation `8835cb57-fb5f-4023-9e7b-77c924599128` on `one-atlas-nbhy.atlassian.net` once the earlier development installation was removed — its presence made the install page report `Installation already exists on this product` and kept the Install button disabled. Rovo then listed the three tools, and a Rovo agent invoked `evaluate-eligibility` twice. The production log reads `evaluate-eligibility ok scenario=S-C01 gate=DECIDED/FEASIBLE duration_ms=6338` and `evaluate-eligibility ok scenario=S-B06 gate=REJECTED duration_ms=5320`.
- **Four-path acceptance was run against the development environment**, on 2026-11-25, on the same Jira site (installation `8c406017-…`, app version 2). The four paths are success, infeasible, input rejection, and network error; the Forge invocation log export is archived with the submission package. Those results describe version 2 as deployed to development, not the production deployment.
- **Not eligible for the Runs on Atlassian program.** The platform returns `not eligible for the Runs on Atlassian program` because the app declares `permissions.external.fetch` to reach an external gateway. This is expected, not a defect, and no submission material claims otherwise.
- **The gateway is a single external dependency.** The evaluation kernel runs outside Atlassian's boundary by design: the point of the exercise is that a verdict comes from a kernel the agent cannot rewrite. If that endpoint is unavailable, the tools fail closed with an explicit error rather than degrading to a permissive default.

`README.zh.md` holds the original internal engineering notes, including audit references to files kept outside this repository. Those paths do not resolve here; the authoritative record is the submission package delivered to the competition.

---

## Demo gateway

Evaluation requests go to `https://h56-qualification-gate.app.workbuddy.host`, gated by a share code embedded in `src/index.js`. The endpoint receives two things: the share code, and the `scenario_id` plus `request` text the caller supplied. It returns a verdict and an inline receipt. The `request` string is free-form and the app does not filter it, so personal data written into it leaves the app boundary; the evaluation service's server-side retention is not documented. See [docs/privacy.html](docs/privacy.html). The share code is rotated after the competition ends.

---

## License

Code and text: **CC BY-NC 4.0** — personal, non-commercial use with attribution. Commercial use requires written permission from the author.
