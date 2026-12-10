/* Customer account page: subscription status, dunning messages, card update, cancel.
 *
 * A new card goes through Secure Fields into a fresh checkout session, then
 * POST /api/subscriptions/:id/payment-method swaps it in. The server deactivates the old
 * card straight away and, if a payment is overdue, charges the new card while the
 * customer is here (with 3-D Secure if the bank asks for it).
 */

const params = new URLSearchParams(location.search);
const subscriptionId = params.get('subscription_id');

const state = { config: null, data: null, sf: null, fields: null, form: null, showAll: false, busy: false };

const CARD_FIELDS = [
  { key: 'number', selector: '#cc-number' },
  { key: 'expiryDate', selector: '#cc-expiry' },
  { key: 'securityCode', selector: '#cc-cvv' },
];

async function init() {
  if (!subscriptionId) return showLoadError();
  const [config, res] = await Promise.all([
    fetch('/api/config').then((r) => r.json()),
    fetch(`/api/subscriptions/${encodeURIComponent(subscriptionId)}`),
  ]);
  if (!res.ok) return showLoadError();
  state.config = config;
  state.data = await res.json();
  render();

  const result = params.get('card_update');
  if (result) {
    showToast(result === 'paid' ? 'Card updated and payment received.' : result === 'saved' ? 'Card updated.' : 'Your bank declined that card.');
    history.replaceState(null, '', `${location.pathname}?subscription_id=${encodeURIComponent(subscriptionId)}`);
  }
}

function showLoadError() {
  document.getElementById('loading').hidden = true;
  document.getElementById('load-error').hidden = false;
}

// ── Rendering ─────────────────────────────────────────────────────
// The hero says where things stand in plain words. When a payment is overdue,
// replacing the card is the one main action on the page.
function heroState(s, inv) {
  const amount = inv ? formatCents(inv.amount, inv.currency) : '';
  const by = inv?.recovery_deadline ? formatDate(inv.recovery_deadline) : null;
  if (s.status === 'canceled') {
    return {
      tone: 'muted',
      title: s.cancel_reason === 'payment_failed' ? 'Your subscription ended because we couldn’t collect payment' : 'Your subscription is canceled',
      explain: `It ended on ${formatDate(s.canceled_at)}. You won’t be charged again.`,
      facts: [],
    };
  }
  if (inv && inv.dunning_state === 'awaiting_payment_method') {
    return {
      tone: 'bad', action: `Add a new card and pay ${amount}`,
      title: 'Your bank declined your card, so we’ve stopped trying it',
      explain: `Add a new card to pay ${amount} and keep your subscription.${by ? ` You have until ${by}.` : ''}`,
      facts: [['Amount due', amount], by && ['Keep access until', by]].filter(Boolean),
    };
  }
  if (inv) {
    return {
      tone: 'warn', action: `Update card and pay ${amount}`,
      title: `We couldn’t collect your ${amount} payment`,
      explain: `${inv.next_attempt_at ? `We’ll try your card again on ${formatDate(inv.next_attempt_at)}.` : 'We’ll try your card again soon.'} You can also update your card and pay now.`,
      facts: [['Amount due', amount], inv.next_attempt_at && ['Next try', formatDate(inv.next_attempt_at)], by && ['Keep access until', by]].filter(Boolean),
    };
  }
  return {
    tone: 'ok',
    title: 'Your subscription is active',
    explain: `Next payment: ${formatCents(s.amount, s.currency)} on ${formatDate(s.current_period_end)}.`,
    facts: [],
  };
}

function render() {
  const { subscription: s, openInvoice: inv, messages, invoices, attempts = [] } = state.data;
  document.getElementById('loading').hidden = true;
  document.getElementById('account').hidden = false;
  window.WizloInspector?.setSubscription(s.id);

  document.getElementById('plan-name').textContent = s.plan_name;

  const h = heroState(s, inv);
  document.getElementById('hero').dataset.tone = h.tone;
  document.getElementById('state-title').textContent = h.title;
  document.getElementById('state-explain').textContent = h.explain;
  h.facts.push(['Plan', `${formatCents(s.amount, s.currency)} / ${s.billing_interval}`]);
  document.getElementById('state-facts').innerHTML = h.facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
  document.getElementById('state-facts').hidden = !h.facts.length;
  document.getElementById('hero-actions').hidden = !h.action;
  document.getElementById('hero-pay-btn').textContent = h.action ?? '';

  // In-app messages
  // Only messages about a payment that is still open; once paid they would contradict the hero.
  const current = messages.filter((m) => inv && m.invoice_id === inv.id);
  document.getElementById('messages-card').hidden = !current.length;
  document.getElementById('messages').innerHTML = current.map((m) =>
    `<li><strong>${escapeHtml(m.subject)}</strong><span>${escapeHtml(m.body.replace(/\s*https?:\/\/\S+/g, '').replace(/[:\s]+$/, '.'))}</span><time>${formatDate(m.sent_at)}</time></li>`).join('');

  // Card on file
  document.getElementById('card-label').textContent = s.card_label
    ? `${capitalize(s.card_scheme ?? 'Card')} •••• ${s.card_label}${s.card_expiry ? ` · expires ${s.card_expiry}` : ''}`
    : 'No card on file';
  const flag = document.getElementById('card-flag');
  flag.hidden = !(s.card_status && s.card_status !== 'active');
  flag.textContent = 'Your bank declined this card. Add a new one to keep your subscription.';

  const canEdit = s.status !== 'canceled';
  // While a payment is overdue the hero carries the main action; the section button repeats it quietly.
  document.getElementById('update-card-btn').hidden = !canEdit || !document.getElementById('card-form').hidden;
  document.getElementById('cancel-sub-btn').hidden = !canEdit;
  document.getElementById('card-consent').textContent = inv
    ? `Saving this card charges it ${formatCents(inv.amount, inv.currency)} now for your overdue payment, and every ${s.billing_interval} after that until you cancel.`
    : `We’ll check this card with your bank (no charge) and use it for future ${s.billing_interval}ly payments until you cancel.`;
  document.getElementById('save-card-btn').textContent = inv ? `Save card and pay ${formatCents(inv.amount, inv.currency)}` : 'Save card';

  // History: one row per period, with every charge attempt under it.
  const byInvoice = {};
  attempts.forEach((a) => { (byInvoice[a.invoice_id] ??= []).push(a); });
  document.getElementById('history').innerHTML = invoices.length ? invoices.map((i) => {
    const status = i.status === 'paid' ? ['Paid', 'ok'] : i.status === 'open' ? ['Overdue', 'warn'] : ['Not collected', 'bad'];
    const tries = (byInvoice[i.id] ?? []).map((a) => `
      <li class="try" data-ok="${a.status === 'approved'}">
        <span class="try-when">${formatDate(a.at)}</span>
        <span class="try-what">${a.kind === 'cit' ? 'You paid' : 'Charged'} •••• ${escapeHtml(a.card_label ?? '')}</span>
        <span class="try-result">${a.status === 'approved' ? 'Approved' : declineWords(a.decline_category)}</span>
      </li>`).join('');
    return `
      <li class="period">
        <div class="period-head">
          <span class="period-dates">${formatDate(i.period_start)} – ${formatDate(i.period_end)}</span>
          <span class="period-amount">${formatCents(i.amount, i.currency)}</span>
          <span class="period-status" data-tone="${status[1]}">${status[0]}</span>
        </div>
        ${tries ? `<ol class="tries">${tries}</ol>` : ''}
      </li>`;
  }).join('') : '<li class="period-empty">No payments yet.</li>';
}

// What a customer should read for each decline category (never the raw code).
function declineWords(cat) {
  return ({
    insufficient_funds: 'Declined: not enough funds',
    hard: 'Declined by your bank',
    do_not_retry: 'Declined by your bank',
    fraud: 'Declined by your bank',
    authentication_required: 'Needed verification',
  })[cat] ?? 'Declined';
}

// ── Card update ───────────────────────────────────────────────────
document.getElementById('update-card-btn').addEventListener('click', openCardForm);
document.getElementById('hero-pay-btn').addEventListener('click', () => {
  openCardForm();
  document.getElementById('pm-card').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
});
document.getElementById('cancel-card-btn').addEventListener('click', () => {
  document.getElementById('card-form').hidden = true;
  document.getElementById('update-card-btn').hidden = false;
});
document.getElementById('save-card-btn').addEventListener('click', submitCard);

async function openCardForm() {
  hideCardError();
  document.getElementById('card-form').hidden = false;
  document.getElementById('update-card-btn').hidden = true;
  if (state.sf) { state.fields.number.focus?.(); return; }

  try {
    const { sessionId } = await postJSON(`/api/subscriptions/${subscriptionId}/payment-method/session`, {});
    const { gr4vyId, environment } = state.config;
    const cdn = `https://cdn.${environment === 'production' ? '' : 'sandbox.'}${gr4vyId}.gr4vy.app/secure-fields/latest`;
    loadStylesheet(`${cdn}/secure-fields.css`);
    await loadScript(`${cdn}/secure-fields.js`);
    mountSecureFields(sessionId);
  } catch (err) {
    showCardError(err.message || 'Card form could not load.');
  }
}

function mountSecureFields(sessionId) {
  /* global SecureFields */
  const { gr4vyId, environment } = state.config;
  const sf = new SecureFields({ gr4vyId, environment, sessionId });
  state.sf = sf;
  const base = {
    fontSize: '16px', color: '#181d27', caretColor: '#6938ef', padding: '0 16px',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    '::placeholder': { color: '#717680' },
  };
  state.fields = {
    number: sf.addCardNumberField('#cc-number', {
      placeholder: '1234 5678 9012 3456',
      styles: { ...base, padding: '0 112px 0 16px' },
      showSchemeIcons: { scheme: true, additionalSchemes: true },
      maskInput: { showLastFour: true },
    }),
    expiryDate: sf.addExpiryDateField('#cc-expiry', { placeholder: 'MM / YY', styles: base }),
    securityCode: sf.addSecurityCodeField('#cc-cvv', { placeholder: 'CVV', styles: base, maskInput: true }),
  };
  sf.setAutoAdvance({ enabled: true });
  sf.addEventListener(SecureFields.Events.READY, () => state.fields.number.focus?.());
  sf.addEventListener(SecureFields.Events.FORM_CHANGE, ({ fields }) => { state.form = fields; renderCardErrors(); });
  sf.addEventListener(SecureFields.Events.CARD_VAULT_SUCCESS, () => saveCard(sessionId));
  sf.addEventListener(SecureFields.Events.CARD_VAULT_FAILURE, ({ message } = {}) => {
    setBusy(false);
    showCardError(message || 'We could not verify your card details.');
  });
}

function fieldError(key, f = { valid: false, empty: true, touched: false }) {
  if (f.valid || (!state.showAll && !f.touched)) return null;
  if (key === 'number') return f.empty ? 'Enter your card number.' : f.complete ? 'This card number is not valid.' : 'Your card number is incomplete.';
  if (key === 'expiryDate') return f.empty ? 'Enter the expiry date.' : f.expired ? 'This card has expired.' : 'Enter the expiry date as MM / YY.';
  return f.empty ? 'Enter the security code.' : 'Your security code is incomplete.';
}

function renderCardErrors() {
  const msgs = [];
  CARD_FIELDS.forEach(({ key, selector }) => {
    const m = fieldError(key, state.form?.[key]);
    document.querySelector(selector).closest('.card-field').classList.toggle('invalid', !!m);
    if (m) msgs.push(m);
  });
  const box = document.getElementById('err-card');
  box.innerHTML = msgs.map((m) => `<span>${m}</span>`).join('');
  box.classList.toggle('show', msgs.length > 0);
  document.getElementById('card-fields').classList.toggle('invalid', msgs.length > 0);
}

function submitCard() {
  if (!state.sf || state.busy) return;
  hideCardError();
  const complete = CARD_FIELDS.every(({ key }) => state.form?.[key]?.valid);
  if (!complete) {
    state.showAll = true;
    renderCardErrors();
    const first = CARD_FIELDS.find(({ key }) => !state.form?.[key]?.valid);
    state.fields[first.key].focus?.();
    return;
  }
  setBusy(true);
  state.sf.submit();
}

async function saveCard(sessionId) {
  try {
    const result = await postJSON(`/api/subscriptions/${subscriptionId}/payment-method`, { checkoutSessionId: sessionId });
    if (result.status === 'requires_action' && result.approvalUrl) {
      location.href = result.approvalUrl; // 3-D Secure, then back to /api/subscriptions/:id/return
      return;
    }
    if (result.status === 'declined') {
      setBusy(false);
      showCardError(result.message);
      resetCardForm();
      return;
    }
    location.href = `${location.pathname}?subscription_id=${encodeURIComponent(subscriptionId)}&card_update=${result.status}`;
  } catch (err) {
    setBusy(false);
    showCardError(err.message);
    resetCardForm();
  }
}

// A checkout session is single-use: after a decline, start the form over with a new one.
function resetCardForm() {
  state.sf = null;
  state.form = null;
  state.showAll = false;
  ['cc-number', 'cc-expiry', 'cc-cvv'].forEach((id) => { document.getElementById(id).innerHTML = ''; });
  document.getElementById('card-form').hidden = true;
  document.getElementById('update-card-btn').hidden = false;
  document.getElementById('update-card-btn').textContent = 'Try another card';
}

// ── Cancel ────────────────────────────────────────────────────────
document.getElementById('cancel-sub-btn').addEventListener('click', async () => {
  if (!confirm(`Cancel ${state.data.subscription.plan_name}? This takes effect immediately.`)) return;
  try {
    await postJSON(`/api/subscriptions/${subscriptionId}/cancel`, {});
    location.reload();
  } catch (err) {
    showToast(err.message);
  }
});

// ── Helpers ───────────────────────────────────────────────────────
function setBusy(busy) {
  state.busy = busy;
  const btn = document.getElementById('save-card-btn');
  btn.disabled = busy;
  if (busy) { btn.dataset.label = btn.textContent; btn.innerHTML = '<span class="spinner"></span> Saving…'; }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
}

function showCardError(msg) {
  document.getElementById('card-error-text').textContent = msg;
  document.getElementById('card-error').hidden = false;
}
function hideCardError() { document.getElementById('card-error').hidden = true; }

async function postJSON(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
}
function loadStylesheet(href) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href;
  document.head.appendChild(l);
}

const formatCents = (c, cur = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(c / 100);
const formatDate = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function showToast(msg, duration = 3500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

init();
