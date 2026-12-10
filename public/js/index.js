/* Personal details + product selection page */

const form = document.getElementById('details-form');
const productGrid = document.getElementById('product-grid');
const submitBtn = document.getElementById('submit-btn');

let selectedProductId = null;
let products = [];

// ── Load products and plans from backend config ───────────────
let plans = [];
let planInterval = 'month';

async function loadProducts() {
  const res = await fetch('/api/config');
  const config = await res.json();
  plans = config.plans ?? [];
  products = [...config.products, ...plans];

  productGrid.innerHTML = '';
  config.products.forEach((p) => {
    const card = document.createElement('div');
    card.className = 'product-card';
    card.dataset.id = p.id;
    card.innerHTML = `
      <div class="product-emoji">${p.emoji}</div>
      <div class="product-name">${p.name}</div>
      <div class="product-desc">${p.description}</div>
      <div class="product-price">${formatCents(p.amount, p.currency)}</div>
    `;
    card.addEventListener('click', () => selectProduct(p.id));
    productGrid.appendChild(card);
  });
  renderPlans();
}

// Plans are grouped by family ("Wizlo Care", "Wizlo Pro"); the toggle picks the billing period.
function renderPlans() {
  const box = document.getElementById('plan-cards');
  const families = {};
  plans.forEach((p) => {
    const family = p.name.replace(/\s+(Monthly|Annual)$/, '');
    (families[family] ??= { family, description: p.description.replace(/,\s*billed (monthly|yearly)$/, '') })[p.interval] = p;
  });
  box.innerHTML = '';
  Object.values(families).forEach((f) => {
    const p = f[planInterval] ?? f.year ?? f.month;
    const onlyAnnual = !f.month;
    const saving = f.month && f.year ? f.month.amount * 12 - f.year.amount : 0;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'plan-card';
    btn.dataset.id = p.id;
    btn.setAttribute('aria-pressed', String(selectedProductId === p.id));
    btn.innerHTML = `
      <span class="plan-name">${f.family}</span>
      <span class="plan-desc">${f.description}</span>
      <span class="plan-price">${formatCents(p.amount, p.currency)}<span class="plan-per"> / ${p.interval}</span></span>
      <span class="plan-note">${onlyAnnual && planInterval === 'month' ? 'Annual billing only'
        : p.interval === 'year' && saving > 0 ? `${formatCents(saving, p.currency)} less than paying monthly`
        : p.interval === 'year' ? 'Billed once a year' : 'Billed every month'}</span>`;
    btn.addEventListener('click', () => selectProduct(p.id));
    box.appendChild(btn);
  });
}

document.querySelectorAll('.plans-seg button').forEach((b) => b.addEventListener('click', () => {
  planInterval = b.dataset.interval;
  document.querySelectorAll('.plans-seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  // Keep the same plan family selected when switching period.
  const current = plans.find((p) => p.id === selectedProductId);
  if (current) {
    const family = current.name.replace(/\s+(Monthly|Annual)$/, '');
    const twin = plans.find((p) => p.name.startsWith(family) && p.interval === planInterval);
    if (twin) selectedProductId = twin.id;
  }
  renderPlans();
}));

function selectProduct(id) {
  selectedProductId = id;
  document.querySelectorAll('.product-card').forEach((c) => {
    c.classList.toggle('selected', c.dataset.id === id);
  });
  document.querySelectorAll('.plan-card').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.id === id)));
  document.getElementById('err-product').classList.remove('show');
}

// ── Validation ─────────────────────────────────────────────────
function validateField(id, test) {
  const el = document.getElementById(id);
  const err = document.getElementById('err-' + id);
  const ok = test(el.value.trim());
  el.classList.toggle('error', !ok);
  err.classList.toggle('show', !ok);
  return ok;
}

function validate() {
  const ok = [
    validateField('firstName', (v) => v.length > 0),
    validateField('lastName',  (v) => v.length > 0),
    validateField('email',     (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)),
    validateField('mobile',    (v) => v.length >= 7),
  ];

  const productOk = !!selectedProductId;
  document.getElementById('err-product').classList.toggle('show', !productOk);
  return ok.every(Boolean) && productOk;
}

// ── Form submit ────────────────────────────────────────────────
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!validate()) return;

  submitBtn.disabled = true;
  submitBtn.innerHTML = '<span class="spinner"></span> Creating order…';

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName:  document.getElementById('firstName').value.trim(),
        lastName:   document.getElementById('lastName').value.trim(),
        email:      document.getElementById('email').value.trim(),
        mobile:     document.getElementById('mobile').value.trim(),
        productId:  selectedProductId,
        // Renewals and retries go out in the customer's local daytime.
        timezone:   Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? 'Server error');

    window.location.href = `/checkout.html?order_id=${data.orderId}`;
  } catch (err) {
    showToast('Error: ' + err.message);
    submitBtn.disabled = false;
    submitBtn.innerHTML = 'Continue to checkout';
  }
});

// ── Helpers ────────────────────────────────────────────────────
function formatCents(cents, currency = 'USD') {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

function showToast(msg, duration = 3500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

loadProducts();
