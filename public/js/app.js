/* Cart in localStorage. The server never trusts these numbers: checkout posts
   SKUs and quantities and recomputes the total from the database. */
(function () {
  const KEY = 'payflow.cart.v1';
  const money = (cents, currency) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency: (currency || 'usd').toUpperCase() }).format(cents / 100);

  function read() {
    try {
      return JSON.parse(localStorage.getItem(KEY) || '[]');
    } catch (e) {
      return [];
    }
  }

  function write(items) {
    localStorage.setItem(KEY, JSON.stringify(items));
    render();
  }

  function add(sku, name, priceCents, qty) {
    const items = read();
    const existing = items.find((i) => i.sku === sku);
    if (existing) existing.quantity = Math.min(existing.quantity + (qty || 1), 10);
    else items.push({ sku, name, priceCents, quantity: Math.min(qty || 1, 10) });
    write(items);
  }

  function clear() {
    localStorage.removeItem(KEY);
    render();
  }

  function total() {
    return read().reduce((sum, i) => sum + i.priceCents * i.quantity, 0);
  }

  function count() {
    return read().reduce((sum, i) => sum + i.quantity, 0);
  }

  function render() {
    const bar = document.getElementById('cart-bar');
    const countEl = document.getElementById('cart-count');
    const totalEl = document.getElementById('cart-total');
    const nav = document.getElementById('nav-cart-count');
    const items = read();
    if (countEl) countEl.textContent = String(count());
    if (totalEl) totalEl.textContent = money(total());
    if (nav) nav.textContent = items.length ? ` (${count()})` : '';
    if (bar) bar.classList.toggle('show', items.length > 0);
  }

  async function checkout(payload) {
    const items = read().map((i) => ({ sku: i.sku, quantity: i.quantity }));
    const res = await fetch('/api/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items, customer: payload }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not start checkout.');
    return data;
  }

  window.PayFlowCart = { read, add, clear, total, count, render, checkout, money };

  document.addEventListener('DOMContentLoaded', () => {
    if (window.location.pathname === '/success') clear();
    render();

    document.querySelectorAll('[data-add-to-cart]').forEach((btn) => {
      btn.addEventListener('click', () => {
        add(btn.dataset.sku, btn.dataset.name, Number(btn.dataset.price), 1);
        btn.textContent = 'Added ✓';
        setTimeout(() => {
          btn.textContent = 'Add to cart';
        }, 1200);
      });
    });

    const modal = document.getElementById('checkout-modal');
    const openBtn = document.getElementById('cart-checkout');
    const closeBtn = document.getElementById('checkout-cancel');
    const form = document.getElementById('checkout-form');

    if (openBtn && modal) openBtn.addEventListener('click', () => modal.classList.add('show'));
    if (closeBtn && modal) closeBtn.addEventListener('click', () => modal.classList.remove('show'));

    if (form) {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submit = form.querySelector('button[type="submit"]');
        const errorBox = document.getElementById('checkout-error');
        submit.disabled = true;
        submit.textContent = 'Starting secure checkout…';
        if (errorBox) errorBox.style.display = 'none';
        try {
          const data = await checkout({
            name: form.customer_name.value.trim(),
            email: form.customer_email.value.trim(),
          });
          // The order now exists on the server; the cart has done its job.
          clear();
          window.location.href = data.checkoutUrl;
        } catch (err) {
          if (errorBox) {
            errorBox.textContent = err.message;
            errorBox.style.display = 'block';
          }
          submit.disabled = false;
          submit.textContent = 'Continue to payment';
        }
      });
    }

    document.querySelectorAll('[data-copy]').forEach((el) => {
      el.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(el.dataset.copy);
          const original = el.querySelector('span')?.textContent;
          const span = el.querySelector('span');
          if (span) {
            span.textContent = 'copied';
            setTimeout(() => {
              span.textContent = original;
            }, 900);
          }
        } catch (e) {
          /* clipboard blocked: the number is visible anyway */
        }
      });
    });
  });
})();
