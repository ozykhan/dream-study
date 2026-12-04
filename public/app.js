// Live mode talks to the coordinator API. Static mode (window.__SNAPSHOT__) renders
// a saved set of runs with images inlined, for sharing without a server.
const SNAP = window.__SNAPSHOT__ || null;
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let config = null;
let currentRun = null;
let pollTimer = null;

async function api(path, opts) {
  const res = await fetch(path, { headers: { 'content-type': 'application/json' }, ...opts });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

function fmtMs(ms) {
  if (ms == null) return null;
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

function verificationBadge(v) {
  if (!v) return null;
  switch (v.status) {
    case 'verified': return `<span class="badge ok">Verified</span> re-run on ${esc(v.verifier)} matched (${v.distance}/64 bits differ)`;
    case 'mismatch': return `<span class="badge bad">Mismatch</span> re-run on ${esc(v.verifier)} differs by ${v.distance}/64 bits; credits held back`;
    case 'pending': return `<span class="badge warn">Checking</span> re-running on a second node`;
    case 'skipped': return `<span class="badge">Not checked</span> ${esc(v.reason)}`;
    case 'not-sampled': return `<span class="badge">Not sampled</span> ${Math.round(v.rate * 100)}% of jobs get re-run`;
    default: return esc(v.status);
  }
}

function laneCard(laneId, lane) {
  const facts = [];
  const add = (k, v) => { if (v != null && v !== '') facts.push(`<dt>${k}</dt><dd>${v}</dd>`); };
  let frame;
  if (lane.status === 'done' && lane.image) {
    frame = `<img src="${esc(lane.image)}" alt="${esc(lane.title)} output" loading="lazy">`;
  } else if (lane.status === 'queued' || lane.status === 'running') {
    frame = `<div class="state"><div class="spinner"></div>${esc(lane.waiting || 'Rendering')}</div>`;
  } else if (lane.status === 'skipped') {
    frame = `<div class="state">${esc(lane.reason)}</div>`;
  } else {
    frame = `<div class="state error">${esc(lane.error || 'Failed')}${lane.httpStatus ? `<br><small>HTTP ${lane.httpStatus}${lane.code ? `, ${esc(lane.code)}` : ''}</small>` : ''}</div>`;
  }
  add('Model', lane.model && esc(lane.model));
  add('Ran on', lane.node && esc(lane.node));
  add('Time', fmtMs(lane.ms));
  add('Cost', lane.cost && esc(lane.cost));
  add('Check', verificationBadge(lane.verification));
  add('Note', lane.note && esc(lane.note));
  add('Captured', lane.capturedAt && esc(lane.capturedAt + (lane.appVersion ? `, app ${lane.appVersion}` : '')));
  return `<article class="lane" data-lane="${esc(laneId)}">
    <header><div class="title">${esc(lane.title)}</div>${lane.subtitle ? `<div class="subtitle">${esc(lane.subtitle)}</div>` : ''}</header>
    <div class="frame">${frame}</div>
    ${facts.length ? `<dl class="facts">${facts.join('')}</dl>` : ''}
  </article>`;
}

function renderRun(run) {
  currentRun = run;
  const preset = run.presetId && (config?.presets || []).find((p) => p.id === run.presetId);
  $('#run-head').innerHTML = `<div class="prompt">“${esc(run.prompt)}”</div>
    <div class="meta">${preset ? `${esc(preset.label)}: ${esc(preset.why)} · ` : ''}${new Date(run.createdAt).toLocaleString()}</div>`;
  $('#lanes').innerHTML = Object.entries(run.lanes).map(([id, lane]) => laneCard(id, lane)).join('');
}

function renderNetwork(net) {
  const perUsd = config?.credits?.perUsd || 100;
  $('#credits-note').textContent = config?.credits?.note || '';
  $('#nodes tbody').innerHTML = net.nodes.length ? net.nodes.map((n) => `<tr>
      <td>${esc(n.name)}</td>
      <td>${esc(n.chip)}${n.ramGb ? `, ${n.ramGb} GB` : ''}<br><span class="muted">${esc(n.models.join(', '))} on ${esc(n.device || n.backend)}</span></td>
      <td class="num">${n.jobsDone}</td>
      <td>${n.verifiedOk} ok${n.verifiedBad ? `, <span class="error">${n.verifiedBad} bad</span>` : ''}${n.leasesLost ? `, ${n.leasesLost} lost` : ''}</td>
      <td>${n.online ? (n.busy ? '<span class="badge warn">Working</span>' : '<span class="badge ok">Online</span>') : '<span class="badge">Offline</span>'}</td>
    </tr>`).join('') : '<tr><td colspan="5" class="muted">No node has joined yet. Start one with worker/worker.py.</td></tr>';
  $('#balances tbody').innerHTML = net.balances.length ? net.balances.map((b) => `<tr>
      <td>${esc(b.node)}</td>
      <td class="num">${b.jobs}${b.verifyJobs ? ` + ${b.verifyJobs} checks` : ''}</td>
      <td class="num">${b.credits}</td>
      <td class="num">$${(b.credits / perUsd).toFixed(2)}</td>
    </tr>`).join('') : '<tr><td colspan="4" class="muted">No credits earned yet.</td></tr>';
}

async function refreshHistory() {
  const runs = await api('/api/runs');
  $('#history').innerHTML = runs.slice(0, 12).map((r) => `<li><a href="#${esc(r.id)}" data-run="${esc(r.id)}">${esc(r.prompt.slice(0, 110))}<span class="when">${new Date(r.createdAt).toLocaleString()}</span></a></li>`).join('') || '<li class="muted">None yet.</li>';
}

async function poll(id) {
  clearTimeout(pollTimer);
  const [run, net] = await Promise.all([api(`/api/runs/${id}`), api('/api/network')]);
  renderRun(run);
  renderNetwork(net);
  const busy = Object.values(run.lanes).some((l) => l.status === 'queued' || l.status === 'running' || l.verification?.status === 'pending');
  if (busy) pollTimer = setTimeout(() => poll(id).catch(showError), 1000);
  else { $('#go').disabled = false; refreshHistory().catch(() => {}); }
}

function showError(err) { $('#hint').textContent = String(err.message || err); $('#go').disabled = false; }

function renderPresets(selectedId) {
  $('#presets').innerHTML = config.presets.map((p) => `<button type="button" class="chip" data-preset="${esc(p.id)}" aria-pressed="${p.id === selectedId}">${esc(p.label)}</button>`).join('');
}

async function startLive() {
  config = await api('/api/config');
  let selected = null;
  renderPresets(null);
  const notReady = config.lanes.filter((l) => !l.ready).map((l) => l.title);
  $('#hint').textContent = notReady.length ? `Not configured yet: ${notReady.join(', ')}. Those columns will say why.` : '';
  $('#presets').addEventListener('click', (e) => {
    const id = e.target.closest('[data-preset]')?.dataset.preset;
    if (!id) return;
    selected = id;
    $('#prompt').value = config.presets.find((p) => p.id === id).prompt;
    renderPresets(id);
  });
  $('#prompt').addEventListener('input', () => {
    const match = config.presets.find((p) => p.prompt === $('#prompt').value.trim());
    selected = match?.id || null;
    renderPresets(selected);
  });
  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prompt = $('#prompt').value.trim();
    if (!prompt) return;
    $('#go').disabled = true;
    try {
      const { id } = await api('/api/runs', { method: 'POST', body: JSON.stringify(selected ? { presetId: selected } : { prompt }) });
      location.hash = id;
      await poll(id);
    } catch (err) { showError(err); }
  });
  window.addEventListener('hashchange', () => { const id = location.hash.slice(1); if (id && id !== currentRun?.id) poll(id).catch(showError); });
  renderNetwork(await api('/api/network'));
  await refreshHistory();
  if (location.hash.length > 1) await poll(location.hash.slice(1)).catch(showError);
}

function startStatic() {
  document.body.classList.add('static');
  config = SNAP.config;
  const runs = SNAP.runs;
  const container = $('#lanes').parentElement;
  container.innerHTML = runs.map((run, i) => `<div class="run" id="run-${i}"><div class="run-head"></div><div class="lanes"></div></div>`).join('');
  runs.forEach((run, i) => {
    const root = document.getElementById(`run-${i}`);
    const preset = run.presetId && config.presets.find((p) => p.id === run.presetId);
    root.querySelector('.run-head').innerHTML = `<div class="prompt">“${esc(run.prompt)}”</div><div class="meta">${preset ? `${esc(preset.label)}: ${esc(preset.why)} · ` : ''}${esc(run.createdAt.slice(0, 10))}</div>`;
    root.querySelector('.lanes').innerHTML = Object.entries(run.lanes).map(([id, lane]) => laneCard(id, lane)).join('');
  });
  renderNetwork(SNAP.network);
}

(SNAP ? Promise.resolve(startStatic()) : startLive()).catch(showError);
