/**
 * Zero-network fixture tests for the F1-F3 remediation
 * (audit CODEX_DEPLOY_AUDIT_20261125.md).
 *
 * Monkeypatches globalThis.fetch — no real network is touched.
 * Run: node test/audit_fixes.test.js
 */

const assert = require('assert');
const mod = require('../src/index.js');

const realFetch = globalThis.fetch;
let pass = 0;
let fail = 0;

function okResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function validDecided(scenarioId = 'S-C01') {
  return {
    ok: true,
    scenario: { scenario_id: scenarioId, title: 'T', registered_outcome: 'FEASIBLE' },
    matched_by: 'explicit',
    user_text_role: 'selection-only',
    kernel_path: 'K0->K1->C1->C2',
    result: {
      status: 'DECIDED',
      decision: 'FEASIBLE',
      reason: 'ok',
      exit_code: 0,
      decision_id: 'DECISION:abc',
      semantic_sha256: 'a'.repeat(64),
      evidence_grade: 'SYNTHETIC_ONLY',
      native_calls: 22,
      boundary: {
        authority_granted: false,
        execution_permitted: false,
        candidate_planning_only: true,
      },
    },
  };
}

async function testCase(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`FAIL  ${name}: ${e.message}`);
  }
}

async function main() {
  // ---------------------------------------------------------------- F1
  await testCase('F1.1 happy DECIDED path stays ok, receipt preserved', async () => {
    globalThis.fetch = async () => {
      // session call
      return new Response('', {
        status: 302,
        headers: { 'set-cookie': '__wb_rsc=x; Path=/' },
      });
    };
    const orig = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) return orig(url);
      return okResponse(validDecided());
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'ok');
    assert.strictEqual(out.evidence_receipt.decision_id, 'DECISION:abc');
    assert.strictEqual(out.evidence_receipt.semantic_sha256, 'a'.repeat(64));
    assert.strictEqual(out.evidence_receipt.native_calls, 22);
  });

  await testCase('F1.2 wrong scenario echo -> error (audit probe)', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(validDecided('S-A01')); // gateway returns OTHER scenario
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('scenario mismatch'), out.error);
  });

  await testCase('F1.3 DECIDED missing decision_id -> error (audit probe)', async () => {
    const p = validDecided();
    delete p.result.decision_id;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('decision_id'), out.error);
  });

  await testCase('F1.4 malformed semantic_sha256 -> error (audit probe)', async () => {
    const p = validDecided();
    p.result.semantic_sha256 = 'bad';
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('semantic_sha256'), out.error);
  });

  await testCase('F1.5 unknown status -> error, no fabrication', async () => {
    const p = validDecided();
    p.result.status = 'WEIRD';
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('unexpected gate status'), out.error);
  });

  await testCase('F1.6 legit REJECTED (no decision_id) stays ok, input_rejection noted', async () => {
    const p = {
      ok: true,
      scenario: { scenario_id: 'S-B06', title: 'T', registered_outcome: 'REJECTED' },
      result: {
        status: 'REJECTED',
        decision: null,
        reason: 'input rejected before kernel decision',
        native_calls: 3,
        boundary: { authority_granted: false, execution_permitted: false, candidate_planning_only: true },
      },
    };
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-B06', request: 'r' });
    assert.strictEqual(out.status, 'ok');
    assert.strictEqual(out.gate.status, 'REJECTED');
    assert.strictEqual(out.gate.decision, null);
    assert.strictEqual(out.evidence_receipt.decision_id, null);
    assert.ok(out.evidence_receipt.note.includes('input_rejection'));
    assert.strictEqual(out.evidence_receipt.native_calls, 3);
  });

  await testCase('F1.7 HTTP 500 -> error', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return new Response('boom', { status: 500 });
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('500'), out.error);
  });

  // ---------------------------------------------------------------- F2
  await testCase('F2.1 boundary passed through with verified=true', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(validDecided());
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    const a = out.execution_authority;
    assert.strictEqual(a.verified, true);
    assert.strictEqual(a.authority_granted, false);
    assert.strictEqual(a.execution_permitted, false);
    assert.strictEqual(a.candidate_planning_only, true);
    assert.ok(out.gate.note.includes('NOT an execution authorization'));
  });

  await testCase('F2.2 missing boundary -> UNVERIFIED, not inferred (audit probe)', async () => {
    const p = validDecided();
    delete p.result.boundary;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'ok'); // receipt was valid; authority degrades
    assert.strictEqual(out.execution_authority.verified, false);
    assert.strictEqual(out.execution_authority.authority_granted, null);
    assert.ok(out.execution_authority.note.includes('UNVERIFIED'));
  });

  await testCase('F2.3 non-boolean boundary field -> UNVERIFIED', async () => {
    const p = validDecided();
    p.result.boundary.authority_granted = 'no';
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.execution_authority.verified, false);
    assert.ok(out.execution_authority.note.includes('not boolean'));
  });

  // ---------------------------------------------------------------- F3
  await testCase('F3.1 hung body read aborts under deadline (audit probe)', async () => {
    mod._limits.PER_CALL_MS = 600;
    const controllerRef = { current: null };
    globalThis.fetch = async (url, opts = {}) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      // headers arrive immediately, body never completes
      const controller = new AbortController();
      controllerRef.current = controller;
      const reader = {
        async read() {
          return new Promise((_, reject) => {
            const t = setTimeout(() => reject(new Error('stalled')), 60000);
            if (opts.signal) {
              opts.signal.addEventListener('abort', () => {
                clearTimeout(t);
                reject(new Error('aborted'));
              }, { once: true });
            }
          });
        },
      };
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        body: { getReader: () => reader },
      };
    };
    const t0 = Date.now();
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    const elapsed = Date.now() - t0;
    assert.strictEqual(out.status, 'error', 'must not hang forever');
    assert.ok(elapsed < 5000, `should abort fast, took ${elapsed}ms`);
    assert.ok(out.error.includes('deadline') || out.error.includes('aborted'), out.error);
    mod._limits.PER_CALL_MS = 20000;
  });

  await testCase('F3.2 oversize body -> capped error', async () => {
    mod._limits.MAX_BODY_BYTES = 1024;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(validDecided()); // ~600B valid JSON but cap forces stream path size check
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    // validDecided payload is < 1024B so this should still pass — size cap sanity
    assert.strictEqual(out.status, 'ok');
    mod._limits.MAX_BODY_BYTES = 2 * 1024 * 1024;
  });

  await testCase('F3.3 tiny cap on big body -> error, no hang', async () => {
    mod._limits.MAX_BODY_BYTES = 64;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(validDecided()); // > 64B
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('cap') || out.error.includes('unreachable') || out.error.includes('aborted'), out.error);
    mod._limits.MAX_BODY_BYTES = 2 * 1024 * 1024;
  });

  await testCase('F3.4 network error -> structured error envelope', async () => {
    globalThis.fetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('unreachable'));
  });

  await testCase('F3.5 missing args -> input error before any network call', async () => {
    globalThis.fetch = async () => {
      throw new Error('should not be called');
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('required'));
  });

  // ------------------------------------------------- R1-R3 (reaudit)
  await testCase('R1.1 full boundary reversal (true/true/false) -> named error', async () => {
    const p = validDecided();
    p.result.boundary = { authority_granted: true, execution_permitted: true, candidate_planning_only: false };
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error', 'must NOT be ok with verified:true');
    assert.ok(out.error.includes('boundary violation'), out.error);
  });

  await testCase('R1.2 single reversal: authority_granted=true only -> error', async () => {
    const p = validDecided();
    p.result.boundary.authority_granted = true;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('boundary violation'), out.error);
  });

  await testCase('R1.3 single reversal: execution_permitted=true only -> error', async () => {
    const p = validDecided();
    p.result.boundary.execution_permitted = true;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('boundary violation'), out.error);
  });

  await testCase('R1.4 single reversal: candidate_planning_only=false only -> error', async () => {
    const p = validDecided();
    p.result.boundary.candidate_planning_only = false;
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('candidate_planning_only=false'), out.error);
  });

  await testCase('R1.5 contract-compliant boundary stays ok (control)', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(validDecided());
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'ok');
    assert.strictEqual(out.execution_authority.verified, true);
  });

  await testCase('R2.1 decision="PAY_NOW" -> error (audit probe)', async () => {
    const p = validDecided();
    p.result.decision = 'PAY_NOW';
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('illegal decision'), out.error);
  });

  await testCase('R2.2 evidence_grade="REAL_HOST_VERIFIED" -> error (audit probe)', async () => {
    const p = validDecided();
    p.result.evidence_grade = 'REAL_HOST_VERIFIED';
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('illegal evidence_grade'), out.error);
  });

  await testCase('R2.3 body.ok="false" (string) -> error (audit probe)', async () => {
    const p = validDecided();
    p.ok = 'false';
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('ok flag'), out.error);
  });

  await testCase('R2.4 all four legal decisions stay ok (controls)', async () => {
    for (const d of ['FEASIBLE', 'INFEASIBLE', 'DEFER', 'NEED_MORE_EVIDENCE']) {
      const p = validDecided();
      p.result.decision = d;
      globalThis.fetch = async (url) => {
        if (String(url).includes('sharecode')) {
          return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
        }
        return okResponse(p);
      };
      const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
      assert.strictEqual(out.status, 'ok', `decision ${d} must stay ok`);
      assert.strictEqual(out.gate.decision, d);
    }
  });

  await testCase('R3.1 REJECTED carrying receipt fields -> named conflict error (audit probe)', async () => {
    const p = validDecided(); // full DECIDED receipt
    p.result.status = 'REJECTED'; // only status flipped
    p.result.reason = 'contradictory rejection';
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-C01', request: 'r' });
    assert.strictEqual(out.status, 'error', 'contradictory fields must NOT be nulled into ok');
    assert.ok(out.error.includes('REJECTED receipt conflict'), out.error);
    assert.ok(out.error.includes('decision_id'), out.error);
  });

  await testCase('R3.2 REJECTED with absent fields stays ok (control, = F1.6)', async () => {
    const p = {
      ok: true,
      scenario: { scenario_id: 'S-B06', title: 'T', registered_outcome: 'REJECTED' },
      result: {
        status: 'REJECTED',
        decision: null,
        reason: 'ENV_INPUT_REJECTED',
        native_calls: 3,
        boundary: { authority_granted: false, execution_permitted: false, candidate_planning_only: true },
      },
    };
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    const out = await mod.evaluateEligibility({ scenario_id: 'S-B06', request: 'r' });
    assert.strictEqual(out.status, 'ok');
    assert.strictEqual(out.evidence_receipt.decision_id, null);
  });

  // R3 residual (v2.2.0 reaudit): falsy values are PRESENT, not absent
  function rejectedWith(extra) {
    const p = {
      ok: true,
      scenario: { scenario_id: 'S-B06', title: 'T', registered_outcome: 'REJECTED' },
      result: {
        status: 'REJECTED',
        decision: null,
        reason: 'ENV_INPUT_REJECTED',
        native_calls: 3,
        boundary: { authority_granted: false, execution_permitted: false, candidate_planning_only: true },
        ...extra,
      },
    };
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse(p);
    };
    return mod.evaluateEligibility({ scenario_id: 'S-B06', request: 'r' });
  }

  await testCase('R3.3 decision_id=0 -> conflict error (reaudit probe)', async () => {
    const out = await rejectedWith({ decision_id: 0 });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('REJECTED receipt conflict'), out.error);
  });

  await testCase('R3.4 semantic_sha256=false -> conflict error (reaudit probe)', async () => {
    const out = await rejectedWith({ semantic_sha256: false });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('REJECTED receipt conflict'), out.error);
  });

  await testCase('R3.5 decision=false -> conflict error (reaudit probe)', async () => {
    const out = await rejectedWith({ decision: false });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('REJECTED receipt conflict'), out.error);
  });

  await testCase('R3.6 evidence_grade=0 -> conflict error (reaudit probe)', async () => {
    const out = await rejectedWith({ evidence_grade: 0 });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('REJECTED receipt conflict'), out.error);
  });

  await testCase('R3.7 decision_id="" (empty string) -> conflict error', async () => {
    const out = await rejectedWith({ decision_id: '' });
    assert.strictEqual(out.status, 'error');
    assert.ok(out.error.includes('REJECTED receipt conflict'), out.error);
  });

  await testCase('R3.8 all four fields explicitly null -> ok (explicit-absence control)', async () => {
    const out = await rejectedWith({
      decision: null,
      decision_id: null,
      semantic_sha256: null,
      evidence_grade: null,
    });
    assert.strictEqual(out.status, 'ok');
    assert.strictEqual(out.evidence_receipt.decision_id, null);
  });

  // ------------------------------------------------------------- other tools
  await testCase('list-scenarios happy path', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse({ scenarios: [{ scenario_id: 'S-C01', title: 'T', registered_outcome: 'FEASIBLE', example: 'e' }] });
    };
    const out = await mod.listScenarios();
    assert.strictEqual(out.status, 'ok');
    assert.strictEqual(out.count, 1);
    assert.strictEqual(out.scenarios[0].scenario_id, 'S-C01');
  });

  await testCase('kernel-self-check happy path', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('sharecode')) {
        return new Response('', { status: 302, headers: { 'set-cookie': '__wb_rsc=x' } });
      }
      return okResponse({ kernel_ready: true, closure_members: 139, registered_scenarios: 6, kernel_probe: {}, python: '3.9' });
    };
    const out = await mod.kernelSelfCheck();
    assert.strictEqual(out.status, 'ok');
    assert.strictEqual(out.kernel_ready, true);
  });

  globalThis.fetch = realFetch;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error('runner crashed:', e);
  process.exit(2);
});
