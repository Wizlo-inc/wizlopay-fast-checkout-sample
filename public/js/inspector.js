/* Inspector drawer: shows what this server sent to gr4vy, what came back, what the
 * billing engine decided and which code did it. Mounted on every page; reads
 * /api/inspector/events and stays out of the way until opened. Sandbox only. */

(function () {
  const POLL_OPEN = 2000;
  const POLL_CLOSED = 8000;
  const pageSub = new URLSearchParams(location.search).get('subscription_id');
  const st = {
    open: false,
    after: 0,
    events: [],
    unseen: 0,
    loadedAt: null,
    filter: pageSub ? 'sub' : 'all',
    subscriptionId: pageSub,
    timer: null,
  };

  const ICON = {
    request: '<path d="M4 12L12 4M6 4h6v6" />',
    decision: '<path d="M8 13V9M8 9L4 5M8 9l4-4M4 5V2.5M12 5V2.5" />',
    outreach: '<rect x="2.5" y="4" width="11" height="8" rx="1.5" /><path d="M3 5l5 3.5L13 5" />',
    note: '<circle cx="8" cy="8" r="5.5" /><path d="M8 7.5V11M8 5h.01" />',
  };
  const svg = (k) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] ?? ICON.note}</svg>`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const json = (v) => esc(JSON.stringify(v, null, 2));

  function mount() {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'insp-toggle';
    toggle.id = 'insp-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'insp');
    toggle.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M5 4L1.5 8 5 12M11 4l3.5 4-3.5 4" /></svg><span>Inspect</span><span class="insp-count" id="insp-count" hidden></span>`;
    document.body.appendChild(toggle);

    const panel = document.createElement('aside');
    panel.className = 'insp';
    panel.id = 'insp';
    panel.hidden = true;
    panel.setAttribute('aria-labelledby', 'insp-title');
    panel.innerHTML = `
      <header class="insp-head">
        <div>
          <h2 class="insp-title" id="insp-title" tabindex="-1">Inspector</h2>
          <p class="insp-sub">What this server sent to gr4vy, what came back, and what the billing engine decided. Sandbox only; kept in memory.</p>
        </div>
        <button type="button" class="insp-close" id="insp-close" aria-label="Close inspector">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </header>
      <div class="insp-bar">
        <div class="insp-seg" role="group" aria-label="Show events">
          <button type="button" data-f="all">Everything</button>
          <button type="button" data-f="sub">This subscription</button>
        </div>
        <button type="button" class="insp-clear" id="insp-clear">Clear</button>
      </div>
      <ol class="insp-list" id="insp-list" aria-live="polite"></ol>`;
    document.body.appendChild(panel);

    toggle.addEventListener('click', () => (st.open ? close() : open()));
    panel.querySelector('#insp-close').addEventListener('click', close);
    panel.querySelector('#insp-clear').addEventListener('click', () => { st.events = []; render(); });
    panel.querySelector('.insp-seg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-f]');
      if (!b || b.disabled) return;
      st.filter = b.dataset.f;
      render();
    });
    panel.addEventListener('click', (e) => {
      const copy = e.target.closest('[data-copy]');
      if (!copy) return;
      navigator.clipboard?.writeText(copy.dataset.copy).then(() => {
        copy.textContent = 'Copied';
        setTimeout(() => { copy.textContent = 'Copy path'; }, 1200);
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && st.open) { close(); toggle.focus(); }
    });
  }

  async function poll() {
    try {
      const q = new URLSearchParams({ after: String(st.after) });
      const res = await fetch(`/api/inspector/events?${q}`);
      const data = await res.json();
      if (data.enabled === false) { document.getElementById('insp-toggle')?.remove(); return; }
      if (data.events.length) {
        const fresh = st.loadedAt ? data.events.length : 0;
        st.events.push(...data.events);
        if (st.events.length > 300) st.events.splice(0, st.events.length - 300);
        st.after = data.events[data.events.length - 1].seq;
        if (!st.open) st.unseen += fresh;
        if (st.open) render();
      }
      st.loadedAt = st.loadedAt ?? Date.now();
      badge();
    } catch { /* server restarting; try again next poll */ }
    clearTimeout(st.timer);
    st.timer = setTimeout(poll, st.open ? POLL_OPEN : POLL_CLOSED);
  }

  function badge() {
    const c = document.getElementById('insp-count');
    if (!c) return;
    c.hidden = !st.unseen;
    c.textContent = st.unseen > 99 ? '99+' : String(st.unseen);
    document.getElementById('insp-toggle').setAttribute('aria-label', st.unseen ? `Inspect, ${st.unseen} new events` : 'Inspect');
  }

  function render() {
    const list = document.getElementById('insp-list');
    const segs = document.querySelectorAll('.insp-seg button');
    segs.forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.f === st.filter));
      if (b.dataset.f === 'sub') b.disabled = !st.subscriptionId;
    });
    const shown = st.events
      .filter((e) => st.filter === 'all' || e.subscriptionId === st.subscriptionId)
      .slice()
      .reverse();
    if (!shown.length) {
      list.innerHTML = `<li class="insp-empty">${st.filter === 'sub'
        ? 'Nothing recorded for this subscription since the server started. Update the card here, or play a step in the billing lab, and the gr4vy calls and engine decisions appear.'
        : 'Nothing yet. Pay, update a card or play a lab step, and each gr4vy call and engine decision appears here.'}</li>`;
      return;
    }
    const openIds = new Set([...list.querySelectorAll('details[open]')].map((d) => d.dataset.seq));
    list.innerHTML = shown.map((e) => {
      const hl = e.highlights ? Object.entries(e.highlights).filter(([, v]) => v !== undefined && v !== null && v !== '') : [];
      return `<li class="insp-ev" data-kind="${e.kind}" data-outcome="${e.outcome ?? 'info'}">
        <details data-seq="${e.seq}" ${openIds.has(String(e.seq)) ? 'open' : ''}>
          <summary>
            <span class="insp-ico">${svg(e.kind)}</span>
            <span class="insp-main">
              <span class="insp-line"><span class="insp-ttl">${esc(e.title)}</span>${e.simulated ? '<span class="insp-sim">Scripted</span>' : ''}</span>
              ${e.summary ? `<span class="insp-sum">${esc(e.summary)}</span>` : ''}
            </span>
            <time class="insp-time" datetime="${e.at}">${time(e.at)}</time>
          </summary>
          <div class="insp-detail">
            ${hl.length ? `<dl class="insp-kv">${hl.map(([k, v]) => `<dt>${esc(k)}</dt><dd><code>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</code></dd>`).join('')}</dl>` : ''}
            ${e.rule ? `<p class="insp-rule">${esc(e.rule)}</p>` : ''}
            ${e.code ? `<p class="insp-code"><code>${esc(e.code)}</code><button type="button" class="insp-copy" data-copy="${esc(e.code)}">Copy path</button></p>` : ''}
            ${e.request ? `<details class="insp-raw"><summary>Request sent to gr4vy</summary><pre>${json(e.request)}</pre></details>` : ''}
            ${e.response ? `<details class="insp-raw"><summary>${e.simulated ? 'Scripted response' : 'Response'}</summary><pre>${json(e.response)}</pre></details>` : ''}
          </div>
        </details>
      </li>`;
    }).join('');
  }

  function scrim() {
    let el = document.getElementById('insp-scrim');
    if (!el) {
      el = document.createElement('div');
      el.id = 'insp-scrim'; el.className = 'insp-scrim'; el.hidden = true;
      el.addEventListener('click', () => close());
      document.body.appendChild(el);
    }
    return el;
  }

  function open(opts = {}) {
    if (opts.subscriptionId) { st.subscriptionId = opts.subscriptionId; st.filter = 'sub'; }
    st.open = true;
    st.unseen = 0;
    badge();
    document.getElementById('insp').hidden = false;
    document.body.classList.add('insp-open');
    // On phones the drawer is a sheet over the page: dim it and keep Tab out of what's behind.
    if (matchMedia('(max-width: 640px)').matches) {
      scrim().hidden = false;
      document.querySelector('.page-shell')?.setAttribute('inert', '');
    }
    document.getElementById('insp-toggle').setAttribute('aria-expanded', 'true');
    render();
    document.getElementById('insp-title').focus();
    poll();
  }

  function close() {
    st.open = false;
    document.getElementById('insp').hidden = true;
    document.body.classList.remove('insp-open');
    scrim().hidden = true;
    document.querySelector('.page-shell')?.removeAttribute('inert');
    document.getElementById('insp-toggle').setAttribute('aria-expanded', 'false');
  }

  window.WizloInspector = {
    open,
    close,
    /** Pages that learn their subscription later (e.g. after a fetch) call this. */
    setSubscription(id) { st.subscriptionId = id; if (st.open) render(); },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { mount(); poll(); });
  else { mount(); poll(); }
})();
