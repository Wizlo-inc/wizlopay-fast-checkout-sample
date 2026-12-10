/* Billing engine dashboard: scenario lab, health monitors and subscriptions.
 * Reads /api/billing/*. If BILLING_ADMIN_TOKEN is set on the server, asks for it once
 * and keeps it for this browser tab. */

const $ = (id) => document.getElementById(id);
const DAY = 86_400_000;
let config = null;
let scenarios = [];
let run = JSON.parse(localStorage.getItem('labRun') ?? 'null'); // { scenario, ids, title }
let busy = false;

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = sessionStorage.getItem('billingAdminToken');
  if (token) headers['x-admin-token'] = token;
  const res = await fetch(`/api/billing${path}`, { ...opts, headers });
  if (res.status === 401) {
    const t = prompt('Billing admin token');
    if (!t) throw new Error('Admin token required');
    sessionStorage.setItem('billingAdminToken', t);
    return api(path, opts);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

// ── Tabs ──────────────────────────────────────────────────────────
const TABS = { lab: 'tab-lab', health: 'tab-health', subs: 'tab-subs' };

function selectTab(name, focus = false) {
  for (const [key, id] of Object.entries(TABS)) {
    const on = key === name;
    const tab = $(id);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !on;
    if (on && focus) tab.focus();
  }
  history.replaceState(null, '', `#${name}`);
  if (name === 'health') loadHealth();
  if (name === 'subs') loadSubs();
}

document.querySelector('.lab-tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('[role="tab"]');
  if (tab) selectTab(Object.keys(TABS).find((k) => TABS[k] === tab.id));
});
document.querySelector('.lab-tabs').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const keys = Object.keys(TABS);
  const cur = keys.findIndex((k) => $(TABS[k]).getAttribute('aria-selected') === 'true');
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : (cur + (e.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
  selectTab(keys[next], true);
  e.preventDefault();
});

// ── Engine settings ───────────────────────────────────────────────
function renderConfig() {
  const mids = config.mids.length ? `${config.mids.length} billing MID${config.mids.length > 1 ? 's' : ''}` : 'gr4vy Flow routing';
  $('engine-config').textContent =
    `Ticks every ${config.tickSeconds}s · ${mids} · at most ${config.maxAttemptsPer5Min} attempts per 5 min · ` +
    `${pad(config.daytime[0])}:00–${pad(config.daytime[1])}:00 customer time · breaker at > ${config.breaker.threshold} risk responses in ${config.breaker.windowMinutes} min pauses a MID ${config.breaker.pauseHours} h`;
  $('test-form').hidden = !config.sandbox;
}

// ── Scenario list ─────────────────────────────────────────────────
function renderScenarios() {
  $('scenarios').innerHTML = scenarios.map((s) => `
    <li>
      <button type="button" class="scenario" data-key="${s.key}" aria-pressed="${run?.scenario === s.key}" ${config.sandbox ? '' : 'disabled'}>
        <span class="scenario-top">
          <span class="scenario-title">${esc(s.title)}</span>
          <span class="source-tag ${s.simulated ? 'is-sim' : 'is-real'}">${s.simulated ? 'Scripted issuer' : 'Real gr4vy'}</span>
        </span>
        <span class="scenario-shows">${esc(s.shows)}</span>
        <span class="scenario-rule">${esc(s.rule)}</span>
      </button>
    </li>`).join('');
  $('sandbox-note').textContent = config.sandbox
    ? 'Scripted runs answer with real gr4vy response codes but never call gr4vy; everything after the answer is the real engine. Real runs use your first billing MID.'
    : 'The lab only runs against the gr4vy sandbox.';
}

$('scenarios').addEventListener('click', async (e) => {
  const btn = e.target.closest('.scenario');
  if (!btn || busy) return;
  const s = scenarios.find((x) => x.key === btn.dataset.key);
  setBusy(true, `Starting “${s.title}”…`);
  try {
    const r = await api(`/test/scenarios/${s.key}`, { method: 'POST' });
    run = { scenario: s.key, ids: r.subscriptionIds, title: s.title };
    localStorage.setItem('labRun', JSON.stringify(run));
    renderScenarios();
    if (r.verification && r.verification !== 'approved') showToast(`The real $0 card check came back “${r.verification}”.`);
    await renderRun();
  } catch (err) {
    showToast(err.message);
  } finally {
    setBusy(false);
  }
});

// ── Run ───────────────────────────────────────────────────────────
let runData = [];

async function renderRun() {
  const has = !!run?.ids?.length;
  $('run-empty').hidden = has;
  $('run-body').hidden = !has;
  if (!has) return;

  runData = await Promise.all(run.ids.map((id) => api(`/subscriptions/${id}`)));
  const def = scenarios.find((s) => s.key === run.scenario);
  const first = runData[0].subscription;
  $('run-title').textContent = run.title ?? def?.title ?? first.email;
  $('run-meta').innerHTML = [
    def ? `<span class="source-tag ${def.simulated ? 'is-sim' : 'is-real'}">${def.simulated ? 'Scripted issuer' : 'Real gr4vy'}</span>` : '<span class="source-tag is-real">Subscription</span>',
    esc(`${first.plan_name} · ${money(first.amount, first.currency)}`),
    esc(`${tierName(runData[0].policy.tier)} · ${runData[0].policy.windowDays}-day window · ${first.timezone}`),
    runData.length > 1 ? `${runData.length} subscriptions` : '',
  ].filter(Boolean).join('<span class="sep" aria-hidden="true">·</span>');

  const custStep = def?.customerStep;
  $('customer-step').hidden = !custStep;
  if (custStep) $('customer-step').innerHTML = `<strong>Your turn as the customer.</strong> ${esc(custStep)}`;

  $('portal-link').href = `/account.html?subscription_id=${first.id}`;
  $('portal-link').hidden = runData.length > 1;

  if (runData.length > 1) renderFleet(runData);
  else renderPlan(runData[0]);

  const state = runState(runData);
  $('run-status').innerHTML = state.html;
  $('run-status').dataset.tone = state.tone;
  $('play-btn').disabled = state.done || busy;
  $('play-all-btn').disabled = state.done || busy;
  $('play-btn').textContent = state.done ? 'Run finished' : 'Play next step';
}

/** Where the run stands, in words. */
function runState(data) {
  if (data.length > 1) {
    const sent = data.filter((d) => d.attempts.some((a) => a.kind !== 'cit')).length;
    const held = data.filter((d) => d.invoices[0]?.status === 'open' && d.attempts.filter((a) => a.kind !== 'cit').length === 0 && sent > 0).length;
    const breaker = data[0].breakers.find((b) => data[0].subscription.simulation?.mids?.includes(b.mid));
    const done = sent + held >= data.length && sent > 0;
    return {
      done,
      tone: breaker ? 'bad' : 'neutral',
      html: breaker
        ? `<strong>Circuit breaker open on <code>${esc(breaker.mid)}</code></strong> until ${fmtTime(breaker.paused_until)}. ${held} renewal${held === 1 ? ' is' : 's are'} held; nothing else goes to that MID.`
        : sent ? `${sent} of ${data.length} renewals sent.` : `${data.length} renewals are due. Play to send them.`,
    };
  }
  const d = data[0];
  const sub = d.subscription;
  const inv = d.invoices[0];
  const tz = sub.timezone;
  if (!inv) return { done: false, tone: 'neutral', html: 'The renewal is due now. <strong>Play next step</strong> sends it.' };
  if (inv.status === 'paid') {
    const paid = d.attempts.find((a) => a.invoice_id === inv.id && a.status === 'approved');
    return { done: true, tone: 'ok', html: `<strong>Recovered.</strong> Paid ${paid ? (paid.kind === 'cit' ? 'by the customer with a new card' : paid.attempt_number === 0 ? 'on the renewal' : `on retry ${paid.attempt_number}`) : ''}; the rest of the outreach was canceled.` };
  }
  if (inv.status === 'uncollectible') return { done: true, tone: 'bad', html: '<strong>Written off.</strong> The recovery window closed; the subscription is canceled.' };
  const nextMsg = d.outreach.find((o) => o.invoice_id === inv.id && o.status === 'scheduled');
  if (inv.dunning_state === 'awaiting_payment_method') {
    return { done: false, tone: 'bad', html: `<strong>Retries stopped: the card can't be charged again.</strong> Outreach continues${nextMsg ? `, next ${channelName(nextMsg.channel)} ${fmtTime(nextMsg.scheduled_for, tz)}` : ''}. Save a new card on the customer page to pay it.` };
  }
  if (inv.dunning_state === 'exhausted') {
    return { done: false, tone: 'bad', html: `<strong>No retries left.</strong> Outreach runs until the deadline, ${fmtTime(inv.recovery_deadline, tz)}.` };
  }
  if (inv.next_attempt_at) {
    const label = inv.dunning_state === 'none' ? 'Renewal' : `Retry ${inv.retry_count + 1}`;
    return { done: false, tone: 'neutral', html: `<strong>${label} planned for ${fmtTime(inv.next_attempt_at, tz)}</strong> (customer time).${nextMsg && new Date(nextMsg.scheduled_for) < new Date(inv.next_attempt_at) ? ` Outreach goes out before it (next: ${channelName(nextMsg.channel).toLowerCase()}).` : ''}` };
  }
  return { done: false, tone: 'neutral', html: 'Waiting for the engine.' };
}

// The engine skips ahead in the lab; place everything at the time it was planned for.
function timeline(d) {
  const inv = d.invoices[0];
  const attempts = d.attempts.slice().reverse(); // oldest first
  let prev = null;
  const placed = attempts.map((a) => {
    const v = new Date(a.planned_for ?? prev ?? a.created_at);
    prev = v;
    return { ...a, v };
  });
  const forInv = placed.filter((a) => inv && a.invoice_id === inv.id);
  const msgs = d.outreach.filter((o) => inv && o.invoice_id === inv.id).map((o) => ({ ...o, v: new Date(o.planned_for ?? o.scheduled_for) }));
  const t0 = forInv[0]?.v ?? (inv ? new Date(inv.planned_attempt_at ?? inv.next_attempt_at ?? Date.now()) : new Date());
  const deadline = inv?.planned_deadline ?? inv?.recovery_deadline;
  const next = inv && inv.status === 'open' && inv.next_attempt_at && ['none', 'retrying'].includes(inv.dunning_state)
    ? new Date(inv.planned_attempt_at ?? inv.next_attempt_at) : null;
  return { inv, placed, forInv, msgs, t0, deadline: deadline ? new Date(deadline) : null, next };
}

// Result is carried by a shape inside the dot as well as its color (never color alone).
const GLYPH = {
  'mk-approved': '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 8.2l2.3 2.3 4.7-4.8"/></svg>',
  'mk-declined': '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 5.5l5 5M10.5 5.5l-5 5"/></svg>',
  'mk-failed':   '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4.5v4.5M8 11.3v.2"/></svg>',
};

function renderPlan(d) {
  $('plan').hidden = false;
  const tz = d.subscription.timezone;
  const { inv, placed, forInv, msgs, t0, deadline, next } = timeline(d);
  const windowEnd = deadline ?? new Date(t0.getTime() + d.policy.windowDays * DAY);
  const latest = Math.max(windowEnd.getTime(), ...msgs.map((m) => m.v.getTime()), ...forInv.map((a) => a.v.getTime()), next?.getTime() ?? 0);
  const days = Math.max(d.policy.windowDays, Math.ceil((latest - t0.getTime()) / DAY)) + 1;
  const left = 116;
  // Fit the whole window in the panel on desktop; scroll only when that would squeeze days below 24px.
  const avail = ($('plan-canvas').parentElement?.clientWidth ?? 0) - left - 24;
  const pxDay = Math.max(24, Math.min(44, Math.floor(avail / days)));
  const width = left + days * pxDay + 24;
  const x = (t) => left + ((new Date(t).getTime() - t0.getTime()) / DAY) * pxDay;

  // Engine time: the most recent thing that actually happened.
  const happened = [...forInv.map((a) => a.v), ...msgs.filter((m) => m.status === 'sent').map((m) => m.v)];
  const now = happened.length ? new Date(Math.max(...happened.map((t) => t.getTime()))) : t0;

  const dayCells = Array.from({ length: days }, (_, i) => {
    const t = new Date(t0.getTime() + i * DAY);
    const wd = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz }).format(t);
    const dm = new Intl.DateTimeFormat('en-US', { day: 'numeric', timeZone: tz }).format(t);
    return `<div class="day${wd === 'Fri' ? ' is-fri' : ''}" style="left:${left + i * pxDay}px;width:${pxDay}px">
      <span class="day-wd">${wd.slice(0, 2)}</span><span class="day-n">${dm}</span></div>`;
  }).join('');

  const mark = (cls, t, lane, tip, ref, glyph = '') =>
    `<button type="button" class="mk ${cls}" style="left:${x(t)}px" data-lane="${lane}" data-tip="${esc(tip)}" aria-label="${esc(tip)}" ${ref ? `data-ref="${ref}"` : ''}>${glyph}</button>`;

  const retryMarks = forInv.map((a) => {
    const cls = a.status === 'approved' ? 'mk-approved' : a.status === 'failed' ? 'mk-failed' : 'mk-declined';
    const rule = (a.decision_ref ?? '').split(' · backend/')[0];
    const label = `${attemptName(a)} · ${a.mid ?? 'gr4vy Flow'} · ${a.status === 'approved' ? 'approved' : a.decline_category?.replace('_', ' ') ?? a.status} · ${fmtTime(a.v, tz)}${rule ? ` · ${rule}` : ''}`;
    return mark(`dot ${cls}`, a.v, 'retry', label, `a-${a.id}`, GLYPH[cls]) +
      `<span class="mk-label" style="left:${x(a.v)}px" data-lane="retry">${a.attempt_number === 0 ? 'R' : a.attempt_number}</span>`;
  }).join('');
  const nextMark = next ? mark('dot mk-planned', next, 'retry', `Next: ${inv.dunning_state === 'none' ? 'renewal' : `retry ${inv.retry_count + 1}`} planned ${fmtTime(next, tz)} · ${inv.dunning_state === 'none' ? 'Renewal at the customer’s local daytime' : inv.last_decline === 'insufficient_funds' ? 'Level 2 · Insufficient funds → next Friday' : 'Level 2 · Soft declines → spaced retries'}`, 'next') : '';

  const CH = ['in_app', 'email', 'sms'];
  const msgMarks = msgs.filter((m) => m.status !== 'canceled').map((m) =>
    mark(`sq ${m.status === 'sent' ? 'mk-msg' : 'mk-msg-planned'}`, m.v, `msg-${CH.indexOf(m.channel)}`,
      `${channelName(m.channel)} · ${stepName(m.step)} · ${m.status === 'sent' ? 'sent' : 'planned'} ${fmtTime(m.v, tz)} · Outreach cadence: own schedule, independent of retries`, `o-${m.id}`)).join('');
  const canceled = msgs.filter((m) => m.status === 'canceled').length;

  const fullBlocked = forInv.some((a) => a.decision === 'stop');
  const stopAt = forInv.find((a) => a.decision === 'stop' || a.decision === 'exhausted');

  $('plan-canvas').style.width = `${width}px`;
  $('plan-canvas').innerHTML = `
    <div class="lane-names" aria-hidden="true">
      <span class="ln ln-retry">Retries</span>
      <span class="ln ln-msg">Outreach</span>
      <span class="ln ln-sub" style="top:var(--lane-msg-0)">in-app</span>
      <span class="ln ln-sub" style="top:var(--lane-msg-1)">email</span>
      <span class="ln ln-sub" style="top:var(--lane-msg-2)">SMS</span>
      <span class="ln ln-win">Window</span>
    </div>
    <div class="days">${dayCells}</div>
    <div class="lane-rule" data-lane="retry"></div>
    <div class="lane-rule" data-lane="msg"></div>
    <div class="lane-rule" data-lane="win"></div>
    ${stopAt ? `<div class="retry-stop" style="left:${x(stopAt.v)}px;width:${Math.max(0, x(windowEnd) - x(stopAt.v))}px"><span>${fullBlocked ? 'No more retries on this card' : 'No retries left'}</span></div>` : ''}
    <div class="window-bar" style="left:${left}px;width:${Math.max(0, x(windowEnd) - left)}px">
      <span>${d.policy.windowDays}-day recovery window</span>
    </div>
    <div class="deadline" style="left:${x(windowEnd)}px"><span>Deadline ${fmtDate(windowEnd, tz)}</span></div>
    <div class="engine-now" style="left:${x(now)}px"><span>Engine is here</span></div>
    ${retryMarks}${nextMark}${msgMarks}`;

  const note = [];
  if (canceled) note.push(`${canceled} planned message${canceled === 1 ? ' was' : 's were'} canceled when the invoice was settled.`);
  $('plan').dataset.note = note.join(' ');

  // Decision log: attempts, card checks and sent messages in plan order.
  const items = [
    ...placed.filter((a) => !inv || a.invoice_id === inv.id || a.invoice_id === null).map((a) => ({ t: a.v, kind: 'attempt', a })),
    ...msgs.filter((m) => m.status === 'sent').map((m) => ({ t: m.v, kind: 'msg', m })),
  ].sort((p, q) => p.t - q.t);
  const upcoming = [
    next ? { t: next, text: `${inv.dunning_state === 'none' ? 'Renewal' : `Retry ${inv.retry_count + 1}`} on one MID, ${fmtTime(next, tz)}` } : null,
    ...msgs.filter((m) => m.status === 'scheduled').slice(0, 3).map((m) => ({ t: m.v, text: `${channelName(m.channel)} · ${stepName(m.step)}, ${fmtTime(m.v, tz)}` })),
  ].filter(Boolean).sort((p, q) => p.t - q.t);

  $('decision-log').innerHTML = items.map((it) => it.kind === 'attempt' ? attemptItem(it.a, tz) : msgItem(it.m, tz)).join('') +
    (upcoming.length ? `<li class="dl-item dl-upcoming"><div class="dl-when">Coming up</div><div class="dl-body"><ul class="upcoming">${upcoming.map((u) => `<li>${esc(u.text)}</li>`).join('')}</ul></div></li>` : '') +
    (!items.length ? '<li class="dl-item dl-empty"><div class="dl-body">Nothing has happened yet. <strong>Play next step</strong> sends the renewal.</div></li>' : '');

  renderFacts(d);
}

function attemptItem(a, tz) {
  const result = a.status === 'approved' ? 'Approved' : a.status === 'failed' ? 'MID failed' : `Declined · ${a.decline_category?.replace('_', ' ') ?? ''}`;
  const tone = a.status === 'approved' ? 'ok' : a.status === 'failed' ? 'warn' : 'bad';
  const codes = [a.error_code, a.iso_response_code && `ISO ${a.iso_response_code}`, a.merchant_advice_code && `MAC ${a.merchant_advice_code}`].filter(Boolean).join(' · ');
  const [rule, code] = (a.decision_ref ?? '').split(' · backend/');
  return `<li class="dl-item" id="a-${a.id}">
    <div class="dl-when"><time>${fmtTime(a.v, tz)}</time></div>
    <div class="dl-body">
      <div class="dl-head">
        <span class="dl-what">${attemptName(a)}${a.amount === 0 ? ' · $0 card check' : ''}</span>
        <span class="result" data-tone="${tone}">${esc(result)}</span>
        ${a.simulated ? '<span class="source-tag is-sim">Scripted</span>' : ''}
      </div>
      <p class="dl-route"><code>${esc(a.mid ?? 'gr4vy Flow')}</code>${codes ? ` <span class="muted">${esc(codes)}</span>` : ''}</p>
      ${a.decision_note ? `<p class="dl-why">${esc(a.decision_note)}</p>` : ''}
      ${rule || code ? `<p class="dl-ref">${rule ? `<span class="rule">${esc(rule)}</span>` : ''}${code ? `<code class="path">backend/${esc(code)}</code>` : ''}</p>` : ''}
    </div>
  </li>`;
}

function msgItem(m, tz) {
  return `<li class="dl-item dl-msg" id="o-${m.id}">
    <div class="dl-when"><time>${fmtTime(m.v, tz)}</time></div>
    <div class="dl-body">
      <div class="dl-head"><span class="dl-what">${channelName(m.channel)} · ${stepName(m.step)}</span><span class="result" data-tone="info">Sent</span></div>
      ${m.subject ? `<p class="dl-why">“${esc(m.subject)}”</p>` : ''}
    </div>
  </li>`;
}

function renderFacts(d) {
  const sub = d.subscription;
  const inv = d.invoices[0];
  const card = d.paymentMethods.find((p) => p.id === sub.payment_method_id);
  const old = d.paymentMethods.filter((p) => p.id !== sub.payment_method_id && p.status !== 'active');
  const facts = [
    ['Retries sent', `${d.attempts.filter((a) => inv && a.invoice_id === inv.id && a.kind === 'dunning_mit').length} of up to ${d.policy.maxRetries}`],
    ['Retry gap', `${d.policy.minGapDays}–${d.policy.maxGapDays} days`],
    ['Card on file', card ? `•••• ${card.label} · ${card.status.replace('_', ' ')}` : '—'],
    ...(old.length ? [['Earlier cards', old.map((p) => `•••• ${p.label} (${p.status.replace('_', ' ')})`).join(', ')]] : []),
    ['MIDs', (sub.simulation?.mids?.length ? sub.simulation.mids : config.mids).map((m) => shortMid(m)).join(' → ') || 'gr4vy Flow'],
  ];
  $('run-facts').innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
}

function renderFleet(data) {
  $('plan').hidden = true;
  const rows = data.map((d, i) => {
    const a = d.attempts.find((x) => x.kind !== 'cit');
    return `<li class="dl-item">
      <div class="dl-when">#${i + 1}</div>
      <div class="dl-body">
        ${a ? `<div class="dl-head"><span class="dl-what">Renewal · <code>${esc(a.mid)}</code></span>
          <span class="result" data-tone="${a.status === 'approved' ? 'ok' : 'bad'}">${a.status === 'approved' ? 'Approved' : `Declined · ${esc(a.decline_category?.replace('_', ' ') ?? '')}`}</span>
          <span class="source-tag is-sim">Scripted</span></div>
          ${a.decision_note ? `<p class="dl-why">${esc(a.decision_note)}</p>` : ''}`
        : d.invoices[0] ? `<div class="dl-head"><span class="dl-what">Renewal held</span><span class="result" data-tone="bad">Not sent</span></div>
          <p class="dl-why">Every MID it could use is behind an open circuit breaker. Planned again for ${fmtTime(d.invoices[0].next_attempt_at, d.subscription.timezone)}.</p>
          <p class="dl-ref"><span class="rule">Level 4 · Circuit breaker</span><code class="path">backend/src/billing/mids.ts</code></p>`
        : '<div class="dl-head"><span class="dl-what">Renewal due</span></div>'}
      </div>
    </li>`;
  }).join('');
  $('decision-log').innerHTML = rows;
  $('run-facts').innerHTML = `<div><dt>Breaker rule</dt><dd>More than ${config.breaker.threshold} fraud/velocity responses on one MID in ${config.breaker.windowMinutes} min</dd></div><div><dt>Pause</dt><dd>${config.breaker.pauseHours} hours</dd></div><div><dt>MID</dt><dd><code>${esc(data[0].subscription.simulation?.mids?.[0] ?? '')}</code></dd></div>`;
}

// Hovering a plan mark highlights its log entry; clicking scrolls to it.
$('plan-canvas').addEventListener('click', (e) => {
  const mk = e.target.closest('.mk[data-ref]');
  if (!mk) return;
  const target = document.getElementById(mk.dataset.ref);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('is-flash');
    setTimeout(() => target.classList.remove('is-flash'), 1200);
  }
});

async function playStep() {
  if (!run) return;
  for (const id of run.ids) {
    const r = await api(`/test/subscriptions/${id}/advance`, { method: 'POST' });
    if (r.result?.skipped) showToast('The engine was mid-tick. Try again in a moment.');
  }
}

$('play-btn').addEventListener('click', async () => {
  setBusy(true);
  try { await playStep(); await renderRun(); }
  catch (err) { showToast(err.message); }
  finally { setBusy(false); }
});

$('play-all-btn').addEventListener('click', async () => {
  setBusy(true);
  try {
    for (let i = 0; i < 30; i++) {
      await playStep();
      await renderRun();
      if (runState(runData).done) break;
      await new Promise((r) => setTimeout(r, 350));
    }
  } catch (err) { showToast(err.message); }
  finally { setBusy(false); }
});

$('clear-run').addEventListener('click', () => {
  run = null;
  localStorage.removeItem('labRun');
  renderScenarios();
  renderRun();
});

$('inspect-run').addEventListener('click', () => window.WizloInspector?.open({ subscriptionId: run?.ids?.[0] }));

function setBusy(on, msg) {
  busy = on;
  $('play-btn').disabled = on;
  $('play-all-btn').disabled = on;
  document.querySelectorAll('.scenario').forEach((b) => { b.disabled = on || !config?.sandbox; });
  $('run').setAttribute('aria-busy', String(on));
  if (msg) { $('run-status').textContent = msg; $('run-status').dataset.tone = 'neutral'; }
}

// ── Health ────────────────────────────────────────────────────────
async function loadHealth() {
  try { renderMetrics(await api(`/metrics?days=${$('days').value}`)); }
  catch (err) { showToast(err.message); }
}
$('days').addEventListener('change', loadHealth);

const KIND = { cit: 'Fresh (customer present)', initial_mit: 'Renewal (MIT)', dunning_mit: 'Dunning retry (MIT)' };

function renderMetrics(m) {
  const activeBreakers = m.circuitBreakers.filter((b) => b.active).length;
  const fresh = m.approvalByKind.cit?.rate;
  const mon = [
    ['Bursts over the 5-minute cap', m.monitors.batchWindowsOverCap, '0', m.monitors.batchWindowsOverCap === 0],
    ['Retries sent to hard-declined cards', m.monitors.retriesAfterHardDecline, '0', m.monitors.retriesAfterHardDecline === 0],
    ['MIDs paused by the breaker', activeBreakers, 'None paused', activeBreakers === 0],
    ['Fresh traffic approval', pct(fresh), '≥ 62%', fresh == null ? null : fresh >= 0.62],
    ['Machine-initiated approval', pct(mitRate(m)), 'Trending from ~25% toward 40%+', null],
    ['Machine-initiated share of retries', pct(m.machineInitiatedShareOfRetries), 'The rest are customers updating cards', null],
    ['Network-token coverage', pct(m.networkTokenCoverage), 'Active cards with a token', null],
  ];
  $('monitors').innerHTML = `<thead><tr><th>Monitor</th><th class="num">Now</th><th>Target</th><th>Status</th></tr></thead><tbody>${mon.map(([k, v, t, ok]) => `
    <tr><th scope="row">${k}</th><td class="num">${v}</td><td class="muted">${t}</td>
    <td>${ok === null ? '<span class="status-txt">Watch</span>' : ok ? '<span class="status-txt ok">On target</span>' : '<span class="status-txt bad">Off target</span>'}</td></tr>`).join('')}</tbody>`;

  const r = m.recovery;
  $('views').innerHTML = `
    <div class="view"><span class="view-label">Merchant · recovered ÷ entered dunning</span>
      <span class="view-value">${pct(r.merchantRecoveryRate)}</span><span class="view-sub">${r.recovered} of ${r.enteredDunning} invoices</span></div>
    <div class="view"><span class="view-label">Issuer · approved ÷ dunning attempts</span>
      <span class="view-value">${pct(r.issuerSuccessRate)}</span><span class="view-sub">${r.dunningAttempts} authorization requests</span></div>`;

  $('by-kind').innerHTML = head(['Traffic', 'Attempts', 'Approved', 'Rate']) + rows(
    ['cit', 'initial_mit', 'dunning_mit'].map((k) => {
      const v = m.approvalByKind[k] ?? { attempts: 0, approved: 0, rate: null };
      return [KIND[k], v.attempts, v.approved, pct(v.rate)];
    }));
  $('waterfall').innerHTML = head(['Attempt', 'Sent', 'Approved', 'Success rate']) + (m.retryWaterfall.length
    ? rows(m.retryWaterfall.map((w) => [w.attempt_number === 0 ? '0 · renewal' : w.attempt_number, w.attempts, w.approved, pct(w.rate)]))
    : empty(4, 'No renewals or retries yet'));
  renderHourChart(m.attemptsByUtcHour);
  $('risk').innerHTML = head(['MID', 'Fraud', 'Velocity', 'On fresh traffic']) + (m.riskByMid.length
    ? rows(m.riskByMid.map((v) => [`<code>${esc(shortMid(v.mid))}</code>`, v.fraud, v.velocity, v.fresh])) : empty(4, 'No fraud or velocity responses'));
  $('breakers').innerHTML = head(['MID', 'Reason', 'Paused until']) + (m.circuitBreakers.length
    ? rows(m.circuitBreakers.map((b) => [`<code>${esc(shortMid(b.mid))}</code>`, esc(b.reason), `${fmtTime(b.paused_until)}${b.active ? ' · active' : ''}`])) : empty(3, 'Never tripped'));
  $('by-mid').innerHTML = head(['MID', 'Traffic', 'Attempts', 'Rate']) + (m.approvalByMid.length
    ? rows(m.approvalByMid.map((v) => [`<code>${esc(shortMid(v.mid))}</code>`, KIND[v.kind] ?? v.kind, v.attempts, pct(v.rate)])) : empty(4));
}

function mitRate(m) {
  const a = (m.approvalByKind.initial_mit?.attempts ?? 0) + (m.approvalByKind.dunning_mit?.attempts ?? 0);
  const ok = (m.approvalByKind.initial_mit?.approved ?? 0) + (m.approvalByKind.dunning_mit?.approved ?? 0);
  return a ? ok / a : null;
}

function renderHourChart(data) {
  const byHour = Array.from({ length: 24 }, (_, h) => data.find((d) => d.hour === h) ?? { hour: h, n: 0, on_the_hour: 0 });
  const max = Math.max(1, ...byHour.map((d) => d.n));
  $('hour-chart').innerHTML = byHour.map((d) => `
    <div class="hour-col" data-tip="${pad(d.hour)}:00 UTC · ${d.n} attempt${d.n === 1 ? '' : 's'}${d.on_the_hour ? ` · ${d.on_the_hour} in the first minute` : ''}" tabindex="0">
      <div class="hour-bar" style="height:${d.n ? Math.max(4, (d.n / max) * 100) : 0}%"></div>
    </div>`).join('') +
    '<div class="hour-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>';
  const total = byHour.reduce((s, d) => s + d.n, 0);
  const onHour = byHour.reduce((s, d) => s + d.on_the_hour, 0);
  const peak = byHour.reduce((a, b) => (b.n > a.n ? b : a));
  $('hour-note').textContent = total
    ? `${total} merchant-initiated attempts; busiest hour ${pad(peak.hour)}:00 UTC (${peak.n}). ${onHour} sent in the first minute of an hour; jittered schedules keep this near zero.`
    : 'No merchant-initiated attempts in this window.';
}

// ── Subscriptions ─────────────────────────────────────────────────
const STATE = { none: 'Renewal due', retrying: 'Retrying', awaiting_payment_method: 'Needs a new card', exhausted: 'No retries left' };
let subsFilter = 'real';

async function loadSubs() {
  try { renderSubs(await api('/subscriptions')); }
  catch (err) { showToast(err.message); }
}

function renderSubs(subs) {
  const shown = subs.filter((s) => subsFilter === 'all' || (subsFilter === 'lab' ? !!s.scenario : !s.scenario));
  $('subs').innerHTML = head(['Customer', 'Plan', 'Status', 'Card', 'Dunning', 'Next attempt (customer time)', '']) + (shown.length
    ? `<tbody>${shown.map((s) => `
      <tr>
        <td>${esc(s.email)}${s.scenario ? ' <span class="source-tag is-sim">Lab</span>' : ''}</td>
        <td>${esc(s.plan_name)} · ${money(s.amount, s.currency)}</td>
        <td><span class="status-badge" data-status="${s.status}">${s.status.replace('_', ' ')}</span></td>
        <td>•••• ${esc(s.card_label ?? '—')}${s.card_status && s.card_status !== 'active' ? ` <span class="muted">${s.card_status.replace('_', ' ')}</span>` : ''}</td>
        <td>${s.open_invoice_id ? `${STATE[s.dunning_state] ?? s.dunning_state}${s.retry_count ? ` · ${s.retry_count} retr${s.retry_count === 1 ? 'y' : 'ies'}` : ''}` : '<span class="muted">—</span>'}</td>
        <td>${s.next_attempt_at ? fmtTime(s.next_attempt_at, s.timezone) : '<span class="muted">—</span>'}</td>
        <td class="row-actions">
          <button class="link-btn" data-act="plan" data-id="${s.id}" data-email="${esc(s.email)}">Open plan</button>
          <a class="link-btn" href="/account.html?subscription_id=${s.id}" target="_blank" rel="noopener">Customer page</a>
        </td>
      </tr>`).join('')}</tbody>`
    : empty(7, subsFilter === 'lab' ? 'No lab runs yet. Start one from the Scenario lab.' : 'No subscriptions yet. Buy a plan in the shop, or create a real test subscription above.'));
}

document.querySelector('.seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-filter]');
  if (!b) return;
  subsFilter = b.dataset.filter;
  document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  loadSubs();
});

$('subs').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act="plan"]');
  if (!btn) return;
  const s = (await api(`/subscriptions/${btn.dataset.id}`)).subscription;
  run = { scenario: s.simulation?.scenario ?? null, ids: [s.id], title: s.email };
  localStorage.setItem('labRun', JSON.stringify(run));
  renderScenarios();
  selectTab('lab');
  renderRun();
});

$('test-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/test/subscriptions', { method: 'POST', body: JSON.stringify({ planId: $('test-plan').value, card: $('test-card').value }) });
    showToast(`Created on card •••• ${r.card}. The real $0 card check: ${r.verification}.`);
    loadSubs();
  } catch (err) { showToast(err.message); }
});

$('tick-btn').addEventListener('click', async () => {
  const btn = $('tick-btn');
  btn.disabled = true;
  try {
    const r = await api('/tick', { method: 'POST' });
    showToast(r.skipped ? 'The engine is already running a tick.' : `Tick: ${r.renewals} renewals, ${r.attempts} attempts, ${r.outreach} messages, ${r.expired} written off.`);
    if (run) renderRun();
  } catch (err) { showToast(err.message); }
  btn.disabled = false;
});

// ── Tooltips for plan marks and the hour chart ───────────────────
document.addEventListener('mouseover', tipFor);
document.addEventListener('focusin', tipFor);
document.addEventListener('mouseout', (e) => { if (e.target.closest?.('[data-tip]')) $('chart-tip').hidden = true; });
document.addEventListener('focusout', () => { $('chart-tip').hidden = true; });
function tipFor(e) {
  const el = e.target.closest?.('[data-tip]');
  if (!el) return;
  const tip = $('chart-tip');
  tip.textContent = el.dataset.tip;
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  tip.style.left = `${r.left + r.width / 2 + window.scrollX}px`;
  tip.style.top = `${r.top + window.scrollY - 8}px`;
}

// ── Helpers ───────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%`);
const money = (c, cur = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(c / 100);
const shortMid = (m) => (m && /^[0-9a-f-]{36}$/.test(m) ? `${m.slice(0, 8)}…` : m);
const fmtDate = (d, tz) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz });
const fmtTime = (d, tz) => new Date(d).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const head = (cols) => `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`;
const rows = (rs) => `<tbody>${rs.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`;
const empty = (n, msg = 'No data yet') => `<tbody><tr><td colspan="${n}" class="muted empty-cell">${msg}</td></tr></tbody>`;
const tierName = (t) => ({ monthly: 'Monthly tier', annual: 'Annual tier', high_value: 'High-value tier' }[t] ?? t);
const channelName = (c) => ({ email: 'Email', sms: 'SMS', in_app: 'In-app message' }[c] ?? c);
const stepName = (s) => (s === 'final_notice' ? 'final notice' : s.replace('day_', 'day '));
const attemptName = (a) => (a.kind === 'cit' ? 'Customer payment' : a.attempt_number === 0 ? 'Renewal' : `Retry ${a.attempt_number}`);

function showToast(msg, duration = 4500) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => t.classList.remove('show'), duration);
}

// ── Start ─────────────────────────────────────────────────────────
(async function start() {
  try {
    config = await api('/config');
    renderConfig();
    scenarios = (await api('/scenarios')).scenarios;
    renderScenarios();
    await renderRun();
  } catch (err) {
    showToast(err.message);
  }
  const initial = location.hash.slice(1);
  selectTab(TABS[initial] ? initial : 'lab');
  setInterval(() => {
    if (busy || document.hidden) return;
    if (!$('panel-health').hidden) loadHealth();
    else if (!$('panel-lab').hidden && run) renderRun().catch(() => {});
  }, 30_000);
})();
