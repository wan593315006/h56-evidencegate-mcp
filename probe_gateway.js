/* Probe 2: kernel-status method + evaluate schema */
const H56_BASE = 'https://h56-qualification-gate.app.workbuddy.host';
const SHARECODE = 'TPQ3U52TBS';

(async () => {
  const r1 = await fetch(`${H56_BASE}/?sharecode=${SHARECODE}`, { redirect: 'manual' });
  const cookie = (r1.headers.get('set-cookie') || '').split(';')[0];
  const H = { 'Content-Type': 'application/json', Cookie: cookie };

  // GET kernel-status
  const g = await fetch(`${H56_BASE}/api/kernel-status`, { headers: H });
  console.log('[GET kernel-status]', g.status, (await g.text()).slice(0, 400));

  // scenarios full list (get one scenario_id)
  const s = await (await fetch(`${H56_BASE}/api/scenarios`, { headers: H })).json();
  const ids = s.scenarios.map(x => x.scenario_id);
  console.log('[scenarios] count =', ids.length, 'ids =', ids.join(','));

  // evaluate attempts with different payload shapes on first scenario
  const sc = s.scenarios[0];
  const attempts = [
    { scenario_id: sc.scenario_id, request: sc.example },
    { scenarioId: sc.scenario_id, requestText: sc.example },
    { scenario_id: sc.scenario_id, query: sc.example },
    { case_id: sc.case_id, request: sc.example },
  ];
  for (const body of attempts) {
    const r = await fetch(`${H56_BASE}/api/evaluate`, {
      method: 'POST', headers: H, body: JSON.stringify(body)
    });
    const t = await r.text();
    console.log('[evaluate]', JSON.stringify(Object.keys(body)), '->', r.status, t.slice(0, 400));
    if (r.ok) break;
  }
})().catch(e => { console.error('FATAL', e); process.exit(1); });
