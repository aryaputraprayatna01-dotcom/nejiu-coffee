import { resolveOptions, visibleGroups } from '/assets/options.js';

const { animate, inView, motionValue, springValue, stagger } = window.Motion;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const rupiah = (value) => `Rp${value.toLocaleString('id-ID')}`;
const titleCase = (name) => name.toLowerCase().replace(/(^|\s)\S/g, (letter) => letter.toUpperCase());
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// Database category -> label, colour and hero choice, in sidebar order. New categories fall in at the end.
const bands = [
  ['Kopi Susu', 'Kopi susu', 'berry', 'minum'], ['Espresso Based', 'Espresso', 'mango', 'minum'], ['Cloud Series', 'Cloud', 'sky', 'minum'], ['Filter Coffee', 'Filter', 'papaya', 'minum'],
  ['Signature Sparkling', 'Sparkling', 'matcha', 'minum'], ['Tea', 'Teh', 'mango', 'minum'], ['Signature Non Coffee', 'Signature', 'berry', 'minum'], ['Basic Non Coffee', 'Non kopi', 'sky', 'minum'],
  ['Donburi', 'Nasi', 'papaya', 'makan'], ['Udon', 'Udon', 'matcha', 'makan'], ['Snack', 'Camilan', 'mango', 'makan'], ['Pastry', 'Manis', 'berry', 'makan'],
  ['Tambahan', 'Tambahan', 'sky', 'makan']
];
const colorOf = (category) => `--color: var(--${bands.find(([key]) => key === category)?.[2] || 'sky'})`;
const maxQty = 20;
const addOns = 'Tambahan';
const openHours = [8, 22];

let products = [];
// True on the static demo, which has no server to take orders.
let isDemo = false;
// Lines saved before options had ids cannot be priced, so they are dropped.
let cart = JSON.parse(localStorage.getItem('nejiu-cart') || '[]').filter((line) => Array.isArray(line.options));
let picked = 'all';
let current = null;
let editing = null;
let qty = 1;
let lastOrder = localStorage.getItem('nejiu-order');

/* ---------- 3D photos ---------- */

// Drives one stage: spring values feed both the depth shader and the CSS rotation.
function createTilt(relief) {
  const target = { x: motionValue(0), y: motionValue(0) };
  const x = springValue(target.x, { stiffness: 130, damping: 16 });
  const y = springValue(target.y, { stiffness: 130, damping: 16 });
  let element = null;
  const paint = () => {
    if (!element) return;
    element.style.transform = `perspective(900px) rotateX(${y.get() * 9}deg) rotateY(${x.get() * 14}deg)`;
    relief?.tilt(x.get(), y.get());
  };
  x.on('change', paint);
  y.on('change', paint);
  return {
    attach(next) { if (element && element !== next) element.style.transform = ''; element = next; paint(); },
    to(nextX, nextY) { target.x.set(nextX); target.y.set(nextY); },
    follow(event, box) {
      const rect = box.getBoundingClientRect();
      const clamp = (value) => Math.max(-1, Math.min(1, value));
      this.to(clamp((event.clientX - rect.left) / rect.width * 2 - 1), clamp(1 - (event.clientY - rect.top) / rect.height * 2));
    }
  };
}

function createStage() {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const relief = createRelief(canvas);
  const tilt = createTilt(relief);
  let stage = null;
  return {
    tilt,
    async mount(next, src) {
      if (stage && stage !== next) stage.classList.remove('live');
      stage = next;
      stage.classList.remove('live');
      canvas.remove();
      tilt.attach(stage);
      if (relief && await relief.show(src) && stage === next) { stage.append(canvas); stage.classList.add('live'); }
    },
    unmount(old) {
      if (stage !== old) return;
      tilt.to(0, 0);
    }
  };
}

// Slow turn while nobody is touching the photo.
function sway(tilt, isBusy) {
  if (calm) return () => {};
  const loop = animate(0, Math.PI * 2, { duration: 8, repeat: Infinity, ease: 'linear', onUpdate: (angle) => { if (!isBusy()) tilt.to(Math.sin(angle) * .75, Math.cos(angle) * .35); } });
  return () => loop.stop();
}

function setupHero() {
  document.querySelectorAll('[data-hero]').forEach((stage, index) => {
    const view = createStage();
    const half = stage.closest('.half');
    let busy = false;
    view.mount(stage, stage.dataset.hero);
    if (calm) return;
    animate(stage, { opacity: [0, 1] }, { duration: .4, delay: index * .12 });
    animate(stage.querySelector('img'), { scale: [.7, 1] }, { type: 'spring', stiffness: 140, damping: 13, delay: index * .12 });
    half.addEventListener('pointermove', (event) => { busy = true; view.tilt.follow(event, half); });
    half.addEventListener('pointerleave', () => { busy = false; });
    inView(half, () => sway(view.tilt, () => busy));
  });
}

/* ---------- menu ---------- */

const heroPicks = { all: 'Semua menu', makan: 'Makanan', minum: 'Minuman' };

function categories() {
  const known = bands.map(([key]) => key);
  const extra = [...new Set(products.map((product) => product.category))].filter((key) => !known.includes(key)).map((key) => [key, key, 'sky', '']);
  return [...bands, ...extra].map(([key, label, color, type]) => ({ key, label, color, type, items: products.filter((product) => product.category === key) })).filter((category) => category.items.length);
}

// One item from each category in turn, so the full menu starts with a bit of everything.
function mixed(groups) {
  const longest = Math.max(0, ...groups.map((group) => group.items.length));
  return Array.from({ length: longest }, (_, index) => groups.map((group) => group.items[index])).flat().filter(Boolean);
}

// Egg, rice and beef slices are extras, so they never sit between the main dishes.
const withAddOnsLast = (groups) => [...mixed(groups.filter((group) => group.key !== addOns)), ...mixed(groups.filter((group) => group.key === addOns))];

function visibleProducts(groups) {
  const query = $('#search').value.trim().toLowerCase();
  const list = query
    ? groups.flatMap((group) => group.items.filter((product) => `${product.name} ${group.key} ${group.label}`.toLowerCase().includes(query)))
    : withAddOnsLast(groups.filter((group) => picked === 'all' || picked === group.key || picked === group.type));
  const direction = { low: 1, high: -1 }[$('#sort').value];
  return direction ? list.sort((a, b) => (a.price - b.price) * direction) : list;
}

function renderCategories() {
  $('#cats').innerHTML = `<span class="cat-marker" hidden></span>${[{ key: 'all', label: heroPicks.all, items: products }, ...categories()].map((category) => `<button class="cat" type="button" data-pick="${esc(category.key)}"><span>${category.key === 'all' ? 'Semua<span class="wide"> menu</span>' : esc(category.label)}</span><small>${category.items.length}</small></button>`).join('')}`;
}

function markCategory(key) {
  const marker = $('.cat-marker');
  $('#cats [aria-current]')?.removeAttribute('aria-current');
  const button = [...document.querySelectorAll('#cats .cat')].find((element) => element.dataset.pick === key);
  if (!button) { marker.hidden = true; return; }
  button.setAttribute('aria-current', 'true');
  marker.style.setProperty('--color', key === 'all' ? 'var(--mango)' : getComputedStyle(document.documentElement).getPropertyValue(`--${bands.find(([name]) => name === key)?.[2] || 'sky'}`));
  animate(marker, { y: button.offsetTop }, marker.hidden || calm ? { duration: 0 } : { type: 'spring', stiffness: 340, damping: 32 });
  marker.hidden = false;
}

function renderMenu(pop = true) {
  const query = $('#search').value.trim();
  const groups = categories();
  const list = visibleProducts(groups);
  $('#menu-title').textContent = query ? `Hasil "${query}"` : heroPicks[picked] || groups.find((group) => group.key === picked).label;
  $('#menu-count').textContent = `${list.length} menu`;
  $('#items').innerHTML = list.map((product) => `<li class="item" data-id="${product.id}" style="${colorOf(product.category)}">
      <button class="item-open" type="button"><span class="tile"><span class="stage"><img src="${esc(product.image)}" alt="" loading="lazy" width="320" height="320"></span></span><h3>${esc(titleCase(product.name))}</h3><p class="price">${product.category === addOns ? 'Tambahan, ' : ''}${rupiah(product.price)}</p></button>
      <button class="item-add" type="button" aria-label="Tambah ${esc(titleCase(product.name))}">${icon('plus')}</button></li>`).join('');
  $('#notice').hidden = Boolean(list.length);
  $('#notice').innerHTML = '<p>Menu itu belum ada. Coba kata lain.</p><button class="pill" type="button" data-action="clear-search">Lihat semua menu</button>';
  markCategory(query ? '' : picked);
  if (pop && !calm && list.length) animate([...document.querySelectorAll('.item .stage img')].slice(0, 16), { opacity: [0, 1], y: [40, 0], rotate: [-8, 0], scale: [.8, 1] }, { type: 'spring', stiffness: 170, damping: 16, delay: stagger(.03) });
}

function pick(key) {
  picked = key;
  $('#search').value = '';
  renderMenu();
  $('#menu').scrollIntoView();
}

function setupMenu() {
  const view = createStage();
  const root = $('#items');
  const byId = (item) => products.find((product) => product.id === Number(item.dataset.id));
  root.addEventListener('click', (event) => {
    const item = event.target.closest('.item');
    if (!item) return;
    const product = byId(item);
    if (event.target.closest('.item-add') && !product.options.length) addToCart(product, [], '', 1, item.querySelector('.stage img'));
    else openProduct(product);
  });
  if (calm || !matchMedia('(hover: hover)').matches) return;
  // One shared canvas moves to whichever photo the pointer is on.
  let active = null;
  root.addEventListener('pointerover', (event) => {
    const item = event.target.closest('.item');
    if (item === active) return;
    if (active) view.unmount(active.querySelector('.stage'));
    active = item;
    if (item) view.mount(item.querySelector('.stage'), byId(item).image);
  });
  root.addEventListener('pointermove', (event) => { if (active) view.tilt.follow(event, active.querySelector('.stage')); });
  root.addEventListener('pointerleave', () => { if (active) view.unmount(active.querySelector('.stage')); active = null; });
}

async function loadMenu() {
  try {
    const response = await fetch('/api/products');
    if (!response.ok) throw new Error();
    ({ products, demo: isDemo = false } = await response.json());
    renderCategories();
    renderMenu();
    refreshCart();
  } catch {
    $('#notice').hidden = false;
    $('#notice').innerHTML = '<p>Menu gagal dimuat. Cek koneksi, lalu coba lagi.</p><button class="pill" type="button" data-action="reload">Coba lagi</button>';
  }
}

/* ---------- dialogs ---------- */

function openSheet(id) {
  const dialog = $(id);
  if (dialog.open) return;
  dialog.classList.remove('closing');
  dialog.showModal();
  if (calm) return;
  const from = id === '#cart' && innerWidth > 760 ? { x: ['100%', '0%'] } : { y: [innerWidth > 760 ? 40 : 300, 0], opacity: [0, 1] };
  animate(dialog, from, { type: 'spring', stiffness: 260, damping: 28 });
}

async function closeSheet(dialog) {
  if (!dialog.open || dialog.classList.contains('closing')) return;
  dialog.classList.add('closing');
  // The timer closes the sheet even when the browser is too busy to finish the animation.
  if (!calm) await Promise.race([
    animate(dialog, dialog.id === 'cart' && innerWidth > 760 ? { x: '100%' } : { y: innerWidth > 760 ? 24 : 300, opacity: 0 }, { duration: .18, ease: 'easeIn' }),
    new Promise((resolve) => setTimeout(resolve, 260))
  ]);
  dialog.close();
}

async function switchSheet(from, to) { await closeSheet($(from)); openSheet(to); }

/* ---------- product ---------- */

let productView;
let dragging = false;
function setupProduct() {
  productView = createStage();
  const box = $('.product-stage');
  let stop = () => {};
  box.addEventListener('pointerdown', (event) => { dragging = true; box.setPointerCapture(event.pointerId); });
  box.addEventListener('pointermove', (event) => { if (!calm && (dragging || event.pointerType === 'mouse')) { dragging = true; productView.tilt.follow(event, box); } });
  for (const name of ['pointerleave', 'pointerup', 'pointercancel']) box.addEventListener(name, () => { dragging = false; });
  $('#product').addEventListener('close', () => { stop(); editing = null; });
  $('#product').addEventListener('sway', () => { stop(); stop = sway(productView.tilt, () => dragging); });
  $('#product-options').addEventListener('change', (event) => { applyNone(event.target); updateOptions(); });
  $('#product-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const ids = chosenIds();
    const { error, groupId } = resolveOptions(current.options, ids);
    if (error) { showOptionError(error, groupId); return; }
    addToCart(current, ids, $('#product-note').value.trim(), qty, $('#product-image'));
    closeSheet($('#product'));
  });
  $('#product .stepper').addEventListener('click', (event) => {
    const step = Number(event.target.closest('[data-step]')?.dataset.step || 0);
    qty = Math.max(1, Math.min(maxQty, qty + step));
    updateBuy();
  });
}

const chosenIds = () => [...document.querySelectorAll('#product-options fieldset:not([hidden]) input:checked')].map((input) => Number(input.value)).filter(Boolean);
const extraOf = (product, ids) => product.options.flatMap((group) => group.choices).filter((choice) => ids.includes(choice.id)).reduce((sum, choice) => sum + choice.price, 0);

function updateBuy() {
  $('#product-qty').textContent = qty;
  $('#product-total').textContent = rupiah((current.price + extraOf(current, chosenIds())) * qty);
}

// In an optional group "Tanpa tambahan" and the real choices switch each other off.
function applyNone(input) {
  if (input.type !== 'checkbox') return;
  const boxes = [...input.closest('fieldset').querySelectorAll('input')];
  const none = boxes.find((box) => !box.value);
  if (!none) return;
  if (input === none) boxes.forEach((box) => { box.checked = box === none; });
  else none.checked = !boxes.some((box) => box !== none && box.checked);
}

function updateOptions() {
  const shown = visibleGroups(current.options, chosenIds());
  document.querySelectorAll('#product-options fieldset').forEach((field) => {
    const group = current.options.find((entry) => entry.id === Number(field.dataset.group));
    const wasHidden = field.hidden;
    field.hidden = !shown.includes(group);
    if (wasHidden && !field.hidden && !calm) animate(field, { opacity: [0, 1], y: [-8, 0] }, { duration: .2 });
    const chosen = [...field.querySelectorAll('input:checked')].filter((input) => input.value).length;
    if (chosen >= group.min) field.querySelector('.error').textContent = '';
    if (group.max > 1) field.querySelectorAll('input').forEach((input) => { input.disabled = Boolean(input.value) && !input.checked && chosen >= group.max; });
  });
  updateBuy();
}

function showOptionError(message, groupId) {
  const field = $(`#product-options [data-group="${groupId}"]`);
  if (!field) { showToast(message); return; }
  field.querySelector('.error').textContent = message;
  field.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  field.querySelector('input').focus({ preventScroll: true });
}

function optionField(group, chosen) {
  const single = group.max === 1;
  const isOn = (choice) => chosen ? chosen.includes(choice.id) : choice.isDefault;
  const input = (value, label, checked, price = 0) => `<label><input type="${single ? 'radio' : 'checkbox'}" name="group-${group.id}" value="${value}" ${checked ? 'checked' : ''}><span>${esc(label)}${price ? `<small>+${rupiah(price)}</small>` : ''}</span></label>`;
  const rule = group.min ? (single ? 'Wajib' : `Pilih ${group.min === group.max ? group.min : `${group.min}–${group.max}`}`) : single ? 'Boleh kosong' : `Boleh kosong, maksimal ${group.max}`;
  return `<fieldset data-group="${group.id}"><legend>${esc(group.name)} <small>${rule}</small></legend><div class="choices">
    ${group.min ? '' : input('', 'Tanpa tambahan', !group.choices.some(isOn))}${group.choices.map((choice) => input(choice.id, choice.name, isOn(choice), choice.price)).join('')}</div><p class="error" role="alert"></p></fieldset>`;
}

// With a cart line, the sheet opens with that line's choices and replaces it on submit.
function openProduct(product, line = null) {
  current = product;
  editing = line;
  qty = line?.qty || 1;
  $('#product').style = colorOf(product.category);
  $('#product-image').src = product.image;
  $('#product-image').alt = titleCase(product.name);
  $('#product-name').textContent = titleCase(product.name);
  $('#product-price').textContent = rupiah(product.price);
  $('#product-description').textContent = product.description;
  $('#product-addon').hidden = product.category !== addOns;
  $('#product-options').innerHTML = product.options.map((group) => optionField(group, line?.options)).join('');
  $('#product-note').value = line?.note || '';
  $('#product-submit').textContent = line ? 'Simpan' : 'Tambah';
  updateOptions();
  openSheet('#product');
  $('#product-form').scrollTop = 0;
  productView.mount($('#product-stage'), product.image);
  $('#product').dispatchEvent(new Event('sway'));
}

/* ---------- cart ---------- */

const lineKey = (id, options, note) => JSON.stringify([id, [...options].sort((a, b) => a - b), note]);
const optionText = (line) => line.picked.map((choice) => choice.name + (choice.price ? ` +${rupiah(choice.price)}` : '')).join(', ');
const cartTotal = () => cart.reduce((sum, line) => sum + line.price * line.qty, 0);
const cartCount = () => cart.reduce((sum, line) => sum + line.qty, 0);

function saveCart() {
  localStorage.setItem('nejiu-cart', JSON.stringify(cart));
  const count = cartCount();
  $('#cart-count').textContent = count;
  $('#cart-count').hidden = !count;
  $('#cart-button').setAttribute('aria-label', `Keranjang, ${count} item`);
  $('#cart-bar').hidden = !count;
  $('#bar-count').textContent = `${count} item`;
  $('#bar-total').textContent = rupiah(cartTotal());
}

function addToCart(product, options, note, amount, image) {
  const key = lineKey(product.id, options, note);
  const { picked: choices, extra } = resolveOptions(product.options, options);
  const line = { key, id: product.id, name: product.name, price: product.price + extra, image: product.image, category: product.category, options, picked: choices, note, qty: amount };
  const place = editing ? cart.indexOf(editing) : -1;
  if (place >= 0) cart.splice(place, 1);
  const twin = cart.find((entry) => entry.key === key);
  if (twin) twin.qty = Math.min(maxQty, twin.qty + amount);
  else cart.splice(place >= 0 ? place : cart.length, 0, line);
  const wasEditing = place >= 0;
  editing = null;
  saveCart();
  if (!wasEditing) fly(image);
  showToast(`${titleCase(product.name)} ${wasEditing ? 'diubah' : 'masuk keranjang'}`);
}

// The menu may have changed since the cart was saved: refresh prices, drop lines that can no longer be ordered.
function refreshCart() {
  const before = cart.length;
  cart = cart.flatMap((line) => {
    const product = products.find((entry) => entry.id === line.id);
    const result = product && resolveOptions(product.options, line.options);
    return result && !result.error ? [{ ...line, price: product.price + result.extra, picked: result.picked, image: product.image, category: product.category }] : [];
  });
  saveCart();
  if (cart.length < before) showToast(`${before - cart.length} menu di keranjang berubah. Pilih ulang.`);
}

function fly(image) {
  if (calm || !image) return;
  const from = image.getBoundingClientRect();
  const target = [$('#cart-bar'), $('#cart-button')].find((element) => element.offsetParent || getComputedStyle(element).position === 'fixed' && element.offsetWidth) || $('#cart-button');
  const to = target.getBoundingClientRect();
  const ghost = image.cloneNode();
  ghost.removeAttribute('id');
  ghost.className = 'flying';
  ghost.alt = '';
  Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`, visibility: 'visible', opacity: 1, transform: '' });
  document.body.append(ghost);
  const x = to.left + to.width / 2 - from.left - from.width / 2;
  const y = to.top + to.height / 2 - from.top - from.height / 2;
  animate(ghost, { x: [0, x], y: [0, y], scale: [1, .12], rotate: [0, 25] }, { duration: .6, x: { duration: .6, ease: 'easeIn' }, y: { duration: .6, ease: 'easeOut' } }).then(() => {
    ghost.remove();
    animate(target, { scale: [1, 1.1, 1] }, { duration: .3 });
  });
}

function renderCart() {
  $('#cart-foot').hidden = !cart.length;
  $('#cart-total').textContent = rupiah(cartTotal());
  $('#cart-lines').innerHTML = cart.map((line) => `<article class="cart-line" data-key="${esc(line.key)}"><img src="${esc(line.image)}" alt="" style="${colorOf(line.category)}"><div><h3>${esc(titleCase(line.name))}</h3><p>${esc(optionText(line))}</p>${line.note ? `<p>Catatan: ${esc(line.note)}</p>` : ''}<button class="link" type="button" data-edit aria-label="Ubah ${esc(titleCase(line.name))}">Ubah</button>
    <div><span class="stepper"><button type="button" data-step="-1" aria-label="${line.qty === 1 ? 'Hapus' : 'Kurangi'} ${esc(titleCase(line.name))}">${icon('minus')}</button><b>${line.qty}</b><button type="button" data-step="1" aria-label="Tambah ${esc(titleCase(line.name))}">${icon('plus')}</button></span><b>${rupiah(line.price * line.qty)}</b></div></div></article>`).join('')
    || '<p class="empty">Belum ada isinya. Pilih menu dulu.</p>';
}

$('#cart-lines').addEventListener('click', async (event) => {
  if (event.target.closest('[data-edit]')) {
    const line = cart.find((entry) => entry.key === event.target.closest('.cart-line').dataset.key);
    await closeSheet($('#cart'));
    openProduct(products.find((product) => product.id === line.id), line);
    return;
  }
  const step = event.target.closest('[data-step]')?.dataset.step;
  if (!step) return;
  const { key } = event.target.closest('.cart-line').dataset;
  const line = cart.find((entry) => entry.key === key);
  line.qty = Math.min(maxQty, line.qty + Number(step));
  cart = cart.filter((entry) => entry.qty > 0);
  saveCart();
  renderCart();
  // Rendering replaced the button, so put keyboard focus back.
  const again = [...document.querySelectorAll('.cart-line')].find((element) => element.dataset.key === key);
  (again?.querySelector(`[data-step="${step}"]`) || $('#cart .close')).focus();
});

/* ---------- checkout ---------- */

const summaryRows = (items) => items.map((item) => `<li><span>${item.quantity} ${esc(titleCase(item.name))}<small>${esc(item.options || '')}</small>${item.note ? `<small>Catatan: ${esc(item.note)}</small>` : ''}</span><span>${rupiah(item.subtotal)}</span></li>`).join('');

function renderCheckout() {
  $('#checkout-items').innerHTML = summaryRows(cart.map((line) => ({ quantity: line.qty, name: line.name, options: optionText(line), note: line.note, subtotal: line.price * line.qty })));
  $('#checkout-total').textContent = rupiah(cartTotal());
  $('#place-order').disabled = isDemo || !cart.length;
  if (isDemo) $('#checkout-error').textContent = 'Ini web demo, jadi pesanan tidak bisa dikirim.';
}

async function openCheckout() {
  $('#checkout-form').hidden = false;
  $('#checkout-success').hidden = true;
  $('#checkout-error').textContent = '';
  renderCheckout();
  await switchSheet('#cart', '#checkout');
}

async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Ada masalah. Coba lagi.');
  return result;
}

$('#checkout-form').addEventListener('change', () => {
  const delivery = $('#checkout-form').elements.orderType.value === 'delivery';
  $('#address-field').hidden = !delivery;
  $('#address-field textarea').disabled = !delivery;
  $('#address-field textarea').required = delivery;
});

$('#checkout-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  const button = $('#place-order');
  button.disabled = true;
  $('#checkout-error').textContent = '';
  try {
    const { order } = await request('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: data.name, phone: data.phone },
        orderType: data.orderType,
        deliveryAddress: data.deliveryAddress,
        notes: data.notes,
        expectedTotal: cartTotal(),
        items: cart.map((line) => ({ id: line.id, quantity: line.qty, options: line.options, note: line.note }))
      })
    });
    lastOrder = order.order_number;
    localStorage.setItem('nejiu-order', lastOrder);
    $('#track-number').value = lastOrder;
    cart = [];
    saveCart();
    $('#success-number').textContent = lastOrder;
    $('#pay-error').textContent = '';
    $('#checkout-form').hidden = true;
    $('#checkout-success').hidden = false;
    $('#checkout-success h2').focus();
  } catch (error) {
    $('#checkout-error').textContent = error.message;
    // Prices or stock may have moved, so show the current ones before the next try.
    await loadMenu();
    renderCheckout();
  } finally {
    button.disabled = !cart.length && !$('#checkout-form').hidden;
  }
});

async function pay() {
  const button = $('#pay-order');
  button.disabled = true;
  $('#pay-error').textContent = '';
  try {
    if (!(await request('/api/payment/config')).enabled) throw new Error('Pembayaran online belum aktif. Bayar di kasir saat ambil pesanan.');
    const { paymentUrl } = await request(`/api/orders/${encodeURIComponent(lastOrder)}/payment`, { method: 'POST' });
    if (!paymentUrl) throw new Error('Halaman pembayaran tidak tersedia. Coba lagi.');
    location.assign(paymentUrl);
  } catch (error) {
    $('#pay-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

const paymentLabels = { unpaid: 'Belum dibayar', pending: 'Menunggu pembayaran', paid: 'Sudah dibayar', failed: 'Pembayaran gagal', expired: 'Kedaluwarsa', refunded: 'Dana dikembalikan' };
const orderLabels = { pending: 'Menunggu konfirmasi', confirmed: 'Dikonfirmasi', preparing: 'Sedang dibuat', ready: 'Siap diambil', completed: 'Selesai', cancelled: 'Dibatalkan' };

async function showStatus() {
  if (isDemo) return 'Ini web demo, jadi belum ada pesanan.';
  try {
    const { order } = await request(`/api/orders/${encodeURIComponent(lastOrder)}`);
    $('#status-number').textContent = order.order_number;
    $('#order-status').textContent = orderLabels[order.order_status];
    $('#payment-status').textContent = paymentLabels[order.payment_status];
    $('#order-type').textContent = order.order_type === 'delivery' ? `Antar ke ${order.delivery_address}` : 'Ambil di toko';
    $('#status-items').innerHTML = summaryRows(order.items);
    $('#status-total').textContent = rupiah(order.total);
    await switchSheet('#checkout', '#status');
    return '';
  } catch (error) { return error.message; }
}

/* ---------- bottom of the page ---------- */

function showOpenState() {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Jakarta' }).format(new Date()));
  const [from, to] = openHours;
  const isOpen = hour >= from && hour < to;
  $('#open-state').textContent = isOpen ? `Buka sekarang, tutup jam ${to}.00` : `Sedang tutup, buka jam 0${from}.00`;
  $('#open-state').classList.toggle('open', isOpen);
}

function setupVisit() {
  showOpenState();
  setInterval(showOpenState, 60_000);
  $('#track-number').value = lastOrder || '';
  $('#track-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const number = $('#track-number').value.trim().toUpperCase();
    $('#track-error').textContent = '';
    if (!/^SC-\d+-\d+$/.test(number)) { $('#track-error').textContent = 'Nomornya seperti SC-1798478258231-989'; return; }
    const before = lastOrder;
    lastOrder = number;
    const error = await showStatus();
    if (error) { lastOrder = before; $('#track-error').textContent = error; }
  });
  document.querySelectorAll('[data-visit]').forEach((stage, index) => {
    const view = createStage();
    let ready = false;
    inView(stage, () => {
      if (!ready) { ready = true; view.mount(stage, stage.dataset.visit); if (!calm) animate(stage.parentElement, { y: [160, 0] }, { type: 'spring', stiffness: 110, damping: 14, delay: index * .12 }); }
      return sway(view.tilt, () => false);
    });
  });
}

/* ---------- page ---------- */

function showToast(message) {
  // A modal dialog covers the page, so the toast moves inside it.
  ([...document.querySelectorAll('dialog[open]:not(.closing)')].at(-1) || document.body).append($('#toast'));
  $('#toast').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => $('#toast').classList.remove('show'), 2200);
}

const actions = {
  cart: () => { renderCart(); openSheet('#cart'); },
  checkout: openCheckout,
  pay,
  status: async () => { const error = await showStatus(); if (error) showToast(error); },
  reload: loadMenu,
  'clear-search': () => { pick('all'); $('#search').focus({ preventScroll: true }); }
};

document.addEventListener('click', (event) => {
  const choice = event.target.closest('[data-pick]')?.dataset.pick;
  if (choice && products.length) pick(choice);
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'close') closeSheet(event.target.closest('dialog'));
  else if (action) actions[action]();
});
document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeSheet(dialog); });
  dialog.addEventListener('mousedown', (event) => { if (event.target === dialog && (event.offsetX < 0 || event.offsetY < 0 || event.offsetX > dialog.offsetWidth || event.offsetY > dialog.offsetHeight)) closeSheet(dialog); });
});
$('#search').addEventListener('input', () => { if (!products.length) return; renderMenu(false); $('#menu').scrollIntoView({ behavior: 'instant' }); });
$('#sort').addEventListener('change', () => { if (products.length) renderMenu(); });

saveCart();
setupHero();
setupMenu();
setupProduct();
setupVisit();
loadMenu();
