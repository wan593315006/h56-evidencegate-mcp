/**
 * H56 EvidenceGate MCP — Forge app for Codegeist 2026
 *
 * Exposes the H56 evidence-based eligibility gate as Rovo MCP tools:
 *   list-scenarios / evaluate-eligibility / kernel-self-check
 *
 * Architecture (thin glue, same pattern as P5 Vibe Pay):
 *   Forge function (this file) --HTTPS--> H56 demo gateway --> H56 kernel
 *   The governance kernel is NOT copied into Forge; every decision is
 *   computed by the kernel behind the gateway (139-closure, K0->K1->C1->C2).
 *
 * All request/response schemas below are VERIFIED against the live gateway
 * on 2026-11-25 (see probe results in README and REGISTER_RECORD.md §7-8):
 *   GET  /api/kernel-status  -> { service, kernel_ready, kernel_probe,
 *                                 registered_scenarios, closure_members, ... }
 *   GET  /api/scenarios      -> { scenarios: [ { scenario_id, title,
 *                                 registered_outcome, example, ... } ] }
 *   POST /api/evaluate       { scenario_id, request } ->
 *         { ok, scenario: { scenario_id, title, registered_outcome },
 *           matched_by, user_text_role,
 *           result: { status, decision, reason, decision_id,
 *                     semantic_sha256, native_calls, evidence_grade,
 *                     boundary: { authority_granted, execution_permitted,
 *                                 candidate_planning_only }, ... },
 *           kernel_path }
 *
 * Gateway status enum (live-verified over all 6 scenarios, 2026-11-25):
 *   DECIDED  -> decision_id + semantic_sha256(64-hex) + evidence_grade +
 *               native_calls are ALWAYS present
 *   REJECTED -> legitimate input rejection: decision_id / semantic_sha256 /
 *               evidence_grade may legitimately be ABSENT (never fabricated
 *               here; reported as null with input_rejection note)
 *   Anything else is treated as a protocol error, not success.
 *
 * Known gateway behavior (verified):
 *   - Share-code cookie required: GET /?sharecode=... -> Set-Cookie __wb_rsc,
 *     then send Cookie on API calls. Both steps run inside one invocation.
 *   - decision_id is NOT deterministic across runs: every evaluation is a
 *     fresh decision instance. The auditable receipt is therefore INLINE in
 *     each evaluate response (decision_id + semantic_sha256 + evidence_grade);
 *     there is no server-side receipt lookup endpoint (probed: 404).
 *   - `request` text is used only to select the scenario; it does not enter
 *     the evidence set and does not participate in the computation
 *     (gateway fields matched_by / user_text_role state this explicitly).
 *
 * Remediation 2026-11-25 (audit CODEX_DEPLOY_AUDIT_20261125.md):
 *   F1 - evaluate responses are now validated against the scenario echo and
 *        the status-dependent receipt contract before status:ok is emitted.
 *   F2 - result.boundary is passed through as execution_authority with an
 *        explicit verified flag; absence is surfaced as UNVERIFIED, never
 *        inferred. FEASIBLE is an eligibility verdict, NOT authorization.
 *   F3 - the deadline now covers session + request + FULL body read, with a
 *        response size cap. Forge action module limit is 55s (official
 *        limits-invocation page); total budget 45s leaves headroom.
 */

const H56_BASE = 'https://h56-qualification-gate.app.workbuddy.host';
const SHARECODE = 'TPQ3U52TBS';

/**
 * Limits. Overridable in tests via the exported _limits object.
 * Official Forge action module timeout: 55s
 * (developer.atlassian.com/platform/forge/limits-invocation/).
 */
const _limits = {
  OVERALL_DEADLINE_MS: 45000, // whole invocation: session + request + body
  PER_CALL_MS: 20000, // per HTTP call incl. body read, < overall deadline
  MAX_BODY_BYTES: 2 * 1024 * 1024, // response size cap
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Eligibility contract constants (R1/R2 remediation).
 * Source of truth: H56 kernel offline_qualification_v1/contracts.py
 * (local copy verified at C:\x0\base\h56\offline_qualification_v1\):
 *   :11     GRADE = "SYNTHETIC_ONLY"
 *   :30-31  BOUNDARY = candidate_planning_only=True, authority_granted=False,
 *           execution_permitted=False
 *   :32-33  ALIASES keys = the four legal eligibility decisions
 *   :156-159 validate_boundary -> exact match, else CANDIDATE_BOUNDARY_VIOLATION
 *   :192    need(core["evidence_grade"] == GRADE, "ENV_SOURCE_GRADE_MISMATCH")
 * The gateway exposes three of the five BOUNDARY fields; tool contract
 * requires exactly false/false/true on those three.
 */
const DECISION_ENUM = ['FEASIBLE', 'INFEASIBLE', 'DEFER', 'NEED_MORE_EVIDENCE'];
const EVIDENCE_GRADE = 'SYNTHETIC_ONLY';

// ---------------------------------------------------------------- internals

/**
 * One AbortController per HTTP call whose timer stays live until the FULL
 * body has been read (F3 fix: previously the timer was cleared as soon as
 * response headers arrived, leaving body reads unprotected).
 * Aborting the controller after headers also cancels the body stream.
 */
async function fetchJson(url, options = {}, deadlineAt) {
  const now = Date.now();
  const remaining = deadlineAt - now;
  if (remaining <= 2000) {
    throw new Error(`overall deadline exhausted before ${url}`);
  }
  const budget = Math.min(_limits.PER_CALL_MS, remaining);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budget);
  let res;
  try {
    res = await fetch(url, { ...options, signal: controller.signal });
    // NOTE: timer is intentionally NOT cleared here — body read below is
    // still covered by the same signal.
    const text = await readBodyCapped(res, controller);
    let body;
    try {
      body = JSON.parse(text);
    } catch (_) {
      body = { rawBody: text.slice(0, 500) };
    }
    return { httpStatus: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/** Read the response body with a hard size cap; abort signal stays armed. */
async function readBodyCapped(res, controller) {
  const cap = _limits.MAX_BODY_BYTES;
  if (!res.body || typeof res.body.getReader !== 'function') {
    // Fallback (no stream support): plain read, still deadline-protected.
    return res.text();
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value ? value.byteLength : 0;
      if (size > cap) {
        try {
          await reader.cancel();
        } catch (_) { /* already failing */ }
        controller.abort();
        throw new Error(`response body exceeds ${cap} byte cap`);
      }
      chunks.push(value);
    }
  } catch (e) {
    if (controller.signal.aborted) {
      throw new Error(`body read aborted: ${e.message}`);
    }
    throw e;
  }
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

// Step 1 of the cookie flow: hit the share-code entry, capture cookie(s).
// F3 fix: this request is deadline- and timer-covered like every other call.
async function h56SessionCookie(deadlineAt) {
  const now = Date.now();
  const remaining = deadlineAt - now;
  if (remaining <= 2000) {
    throw new Error('overall deadline exhausted before session setup');
  }
  const budget = Math.min(_limits.PER_CALL_MS, remaining);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budget);
  let res;
  try {
    res = await fetch(`${H56_BASE}/?sharecode=${SHARECODE}`, {
      redirect: 'manual',
      signal: controller.signal,
    });
    try {
      await readBodyCapped(res, controller); // drain under the same deadline
    } catch (_) { /* cookie lives in headers; body content is irrelevant */ }
    // Node/undici merges Set-Cookie headers into one string.
    const raw = res.headers.get('set-cookie') || '';
    const cookies = raw
      .split(/,(?=[^;]+?=)/)
      .map((c) => c.trim())
      .map((c) => c.split(';')[0])
      .filter(Boolean);
    return cookies.join('; ');
  } finally {
    clearTimeout(timer);
  }
}

async function h56Get(path) {
  const deadlineAt = Date.now() + _limits.OVERALL_DEADLINE_MS;
  const cookie = await h56SessionCookie(deadlineAt);
  return fetchJson(
    `${H56_BASE}${path}`,
    { headers: { Cookie: cookie } },
    deadlineAt,
  );
}

async function h56Post(path, payload) {
  const deadlineAt = Date.now() + _limits.OVERALL_DEADLINE_MS;
  const cookie = await h56SessionCookie(deadlineAt);
  return fetchJson(
    `${H56_BASE}${path}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(payload),
    },
    deadlineAt,
  );
}

function envelope(ok, data) {
  return ok ? { status: 'ok', ...data } : { status: 'error', ...data };
}

// ------------------------------------------------- evaluate receipt checks

/**
 * F1 fix: validate the gateway's evaluate payload before reporting success.
 * Contract comes from live probes over all 6 registered scenarios
 * (2026-11-25): DECIDED always carries a full receipt; REJECTED is a
 * legitimate input rejection that may lack decision_id / sha / grade.
 * Returns null when valid, or a short error reason.
 */
function validateEvaluatePayload(requestedScenarioId, body) {
  const scenario = body.scenario;
  if (!scenario || typeof scenario.scenario_id !== 'string') {
    return 'response missing scenario block';
  }
  if (scenario.scenario_id !== requestedScenarioId) {
    return `scenario mismatch: requested ${requestedScenarioId}, gateway returned ${scenario.scenario_id}`;
  }
  const r = body.result;
  if (!r || typeof r !== 'object') return 'response missing result block';
  if (typeof r.status !== 'string' || !r.status) {
    return 'result.status missing';
  }
  if (r.status === 'DECIDED') {
    if (typeof r.decision !== 'string' || !r.decision) {
      return 'DECIDED without decision';
    }
    // R2: decision must be one of the four kernel ALIASES keys.
    if (!DECISION_ENUM.includes(r.decision)) {
      return `illegal decision '${r.decision}' (kernel contract enum: ${DECISION_ENUM.join(', ')})`;
    }
    if (typeof r.decision_id !== 'string' || !r.decision_id) {
      return 'DECIDED without decision_id';
    }
    if (typeof r.semantic_sha256 !== 'string' || !SHA256_HEX.test(r.semantic_sha256)) {
      return 'DECIDED without valid semantic_sha256 (64-hex)';
    }
    // R2: evidence_grade must equal the kernel GRADE constant.
    if (typeof r.evidence_grade !== 'string' || !r.evidence_grade) {
      return 'DECIDED without evidence_grade';
    }
    if (r.evidence_grade !== EVIDENCE_GRADE) {
      return `illegal evidence_grade '${r.evidence_grade}' (kernel contract: ${EVIDENCE_GRADE})`;
    }
    if (!Number.isInteger(r.native_calls) || r.native_calls < 0) {
      return 'DECIDED without valid native_calls';
    }
  } else if (r.status === 'REJECTED') {
    if (typeof r.reason !== 'string' || !r.reason) {
      return 'REJECTED without reason';
    }
    // R3: only true absence (field missing OR explicit null) is allowed.
    // Presence is decided WITHOUT JavaScript truthiness: falsy values like
    // 0, false, "" are present values that conflict with the 'no decision
    // created' semantics — named rejection, never silently nulled.
    const present = (v) => v !== undefined && v !== null;
    const conflicts = [];
    if (present(r.decision)) conflicts.push('decision');
    if (present(r.decision_id)) conflicts.push('decision_id');
    if (present(r.semantic_sha256)) conflicts.push('semantic_sha256');
    if (present(r.evidence_grade)) conflicts.push('evidence_grade');
    if (conflicts.length) {
      return `REJECTED receipt conflict: fields present that imply a decision instance (${conflicts.join(', ')})`;
    }
  } else {
    return `unexpected gate status '${r.status}' (observed enum: DECIDED, REJECTED)`;
  }
  // R1: candidate-eligibility boundary contract (kernel contracts.py:30-31,
  // validate_boundary :156-159). Present boolean fields must match the
  // contract exactly; any reversal is a named protocol error — never passed
  // through as verified, never rewritten to look normal.
  const b = r.boundary;
  if (b && typeof b === 'object') {
    if (b.authority_granted === true || b.execution_permitted === true) {
      return `candidate boundary violation: authority_granted=${b.authority_granted}, execution_permitted=${b.execution_permitted} (contract: both false)`;
    }
    if (b.candidate_planning_only === false) {
      return 'candidate boundary violation: candidate_planning_only=false (contract: true)';
    }
  }
  return null;
}

/**
 * F2 fix: surface the execution-authority boundary block explicitly.
 * Missing/malformed boundary is reported as verified:false — never inferred,
 * never silently dropped.
 */
function extractAuthority(r) {
  const b = r && r.boundary;
  const out = {
    authority_granted: null,
    execution_permitted: null,
    candidate_planning_only: null,
    verified: false,
    note: '',
  };
  if (!b || typeof b !== 'object') {
    out.note = 'boundary block missing from gateway response — execution authority UNVERIFIED';
    return out;
  }
  const fields = ['authority_granted', 'execution_permitted', 'candidate_planning_only'];
  const bad = fields.filter((k) => typeof b[k] !== 'boolean');
  if (bad.length) {
    out.note = `boundary fields not boolean: ${bad.join(',')} — execution authority UNVERIFIED`;
    for (const k of fields) out[k] = typeof b[k] === 'boolean' ? b[k] : null;
    return out;
  }
  out.authority_granted = b.authority_granted;
  out.execution_permitted = b.execution_permitted;
  out.candidate_planning_only = b.candidate_planning_only;
  out.verified = true;
  return out;
}

// ------------------------------------------------------------------- tools

/**
 * Tool: list-scenarios
 * Returns the scenarios registered in the H56 kernel (compact view).
 */
async function listScenarios() {
  try {
    const { httpStatus, body } = await h56Get('/api/scenarios');
    if (httpStatus !== 200 || !Array.isArray(body.scenarios)) {
      return envelope(false, { error: `gateway returned ${httpStatus}` });
    }
    return envelope(true, {
      count: body.scenarios.length,
      scenarios: body.scenarios.map((s) => ({
        scenario_id: s.scenario_id,
        title: s.title,
        registered_outcome: s.registered_outcome,
        example_request: s.example,
      })),
      source: 'h56-gateway',
    });
  } catch (e) {
    return envelope(false, { error: `H56 gateway unreachable: ${e.message}` });
  }
}

/**
 * Tool: evaluate-eligibility
 * Runs the gate for a registered scenario. The request text selects the
 * scenario; it never enters the evidence set (kernel-native computation).
 * The response carries the auditable receipt inline (decision_id,
 * semantic_sha256, evidence_grade, native_calls) plus the execution-authority
 * boundary. Responses are validated (scenario echo + status-dependent
 * receipt contract) BEFORE status:ok is emitted.
 */
async function evaluateEligibility({ scenario_id, request }) {
  const t0 = Date.now();
  console.log(`[h56] evaluate-eligibility invoked scenario_id=${scenario_id}`);
  if (!scenario_id || !request) {
    console.log(`[h56] evaluate-eligibility rejected: missing args`);
    return envelope(false, {
      error: 'scenario_id and request are both required (see list-scenarios)',
    });
  }
  try {
    const { httpStatus, body } = await h56Post('/api/evaluate', {
      scenario_id,
      request,
    });
    if (httpStatus !== 200) {
      console.log(`[h56] evaluate-eligibility http_error status=${httpStatus}`);
      return envelope(false, {
        error: `gateway returned ${httpStatus}`,
        detail: body.rawBody || body.error || null,
      });
    }
    // R2: the ok flag must be strictly boolean true (string "false" or any
    // other truthy value must not be packaged as success).
    if (body.ok !== true) {
      console.log(`[h56] evaluate-eligibility ok_flag_invalid`);
      return envelope(false, {
        error: `gateway ok flag is not strictly true: ${JSON.stringify(body.ok)}`,
        detail: body.rawBody || body.error || null,
      });
    }
    if (!body.result) {
      return envelope(false, {
        error: `gateway response missing result block`,
        detail: body.rawBody || body.error || null,
      });
    }
    const invalid = validateEvaluatePayload(scenario_id, body);
    if (invalid) {
      console.log(`[h56] evaluate-eligibility validation_failed: ${invalid}`);
      return envelope(false, { error: `gateway response failed validation: ${invalid}` });
    }
    const r = body.result;
    const rejected = r.status === 'REJECTED';
    console.log(
      `[h56] evaluate-eligibility ok scenario=${body.scenario.scenario_id} gate=${r.status}` +
        (rejected ? '' : `/${r.decision}`) +
        ` duration_ms=${Date.now() - t0}`,
    );
    return envelope(true, {
      scenario_id: body.scenario.scenario_id,
      scenario_title: body.scenario.title,
      registered_outcome: body.scenario.registered_outcome,
      gate: {
        status: r.status, // DECIDED / REJECTED (live-verified enum)
        decision: rejected ? null : r.decision,
        reason: r.reason,
        exit_code: r.exit_code,
        note: rejected
          ? 'input rejected before kernel decision — no decision instance was created'
          : 'eligibility verdict only; NOT an execution authorization',
      },
      evidence_receipt: rejected
        ? {
            decision_id: null,
            semantic_sha256: null,
            evidence_grade: null,
            native_calls: r.native_calls,
            note: 'input_rejection: receipt fields legitimately absent (gateway contract, live-verified)',
          }
        : {
            decision_id: r.decision_id,
            semantic_sha256: r.semantic_sha256,
            evidence_grade: r.evidence_grade,
            native_calls: r.native_calls,
            note: 'decision_id is a fresh instance id (non-deterministic); there is no server-side receipt lookup',
          },
      execution_authority: extractAuthority(r),
      computation: {
        path: body.kernel_path,
        text_role: body.user_text_role,
      },
      source: 'h56-gateway',
    });
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    console.log(`[h56] evaluate-eligibility network_error ${aborted ? 'aborted' : e.message}`);
    return envelope(false, {
      error: aborted
        ? `H56 gateway call aborted: deadline/timeout exceeded (${e.message})`
        : `H56 gateway unreachable: ${e.message}`,
    });
  }
}

/**
 * Tool: kernel-self-check
 * Gateway health probe: whether the kernel behind the demo gateway reports
 * itself ready. This is the gateway's own report, not an independent proof
 * of remote source identity (see README limitations).
 */
async function kernelSelfCheck() {
  try {
    const { httpStatus, body } = await h56Get('/api/kernel-status');
    if (httpStatus !== 200) {
      return envelope(false, {
        kernel_ready: false,
        error: `gateway returned ${httpStatus}`,
      });
    }
    return envelope(true, {
      kernel_ready: body.kernel_ready === true,
      closure_members: body.closure_members,
      registered_scenarios: body.registered_scenarios,
      kernel_probe: body.kernel_probe,
      python: body.python,
      source: 'h56-gateway',
    });
  } catch (e) {
    return envelope(false, {
      kernel_ready: false,
      error: `H56 gateway unreachable: ${e.message}`,
    });
  }
}

// ------------------------------------------------------- Forge entry point

module.exports = {
  listScenarios,
  evaluateEligibility,
  kernelSelfCheck,
  _limits, // test hook: lets fixture tests shrink deadlines/size caps
};
