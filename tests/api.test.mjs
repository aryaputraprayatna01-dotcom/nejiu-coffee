import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const port = 3011;
const adminPassword = randomUUID();
const base = `http://localhost:${port}`;
// A throwaway database, so tests never add orders to the real one.
const dataDir = mkdtempSync(join(tmpdir(), 'nejiu-test-'));
const server = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], { env: { ...process.env, PORT: String(port), ADMIN_PASSWORD: adminPassword, DATABASE_PATH: join(dataDir, 'test.db') }, stdio: 'ignore' });
let failures = 0;
const check = (passed, message) => { if (!passed) { failures += 1; console.error(`FAIL ${message}`); } };
const waitForServer = async () => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { await fetch(`${base}/api/health`); return; } catch { await sleep(100); }
  }
  throw new Error('Server did not start');
};
try {
  await waitForServer();
  const post = (body) => fetch(`${base}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const common = { customer: { name: 'Test User', phone: '08123456789' }, items: [{ id: 3, quantity: 1 }] };
  const pickup = await post({ ...common, orderType: 'pickup' });
  check(pickup.status === 201, `pickup expected 201, got ${pickup.status}`);
  const delivery = await post({ ...common, orderType: 'delivery', deliveryAddress: 'Jl. Kopi No. 7, Bandung' });
  check(delivery.status === 201, `delivery expected 201, got ${delivery.status}`);
  const missingAddress = await post({ ...common, orderType: 'delivery' });
  check(missingAddress.status === 400, `missing address expected 400, got ${missingAddress.status}`);
  const badPhone = await post({ ...common, customer: { ...common.customer, phone: '123' } });
  check(badPhone.status === 400, `bad phone expected 400, got ${badPhone.status}`);
  const order = (await delivery.json()).order;
  check(order.delivery_address === 'Jl. Kopi No. 7, Bandung', 'delivery address was not saved');
  for (const path of ['/', '/app.js', '/styles.css', '/assets/relief.js']) {
    const { status } = await fetch(base + path);
    check(status === 200, `${path} expected 200, got ${status}`);
  }
  for (const path of ['/.env', '/server.js', '/data/coffee-shop.db', '/foto/..%2f.env', '/foto/..%5c.env', '/foto/..%2f..%2f.env', '/..%2fsrc%2fserver.js', '/..%5c.env', '/assets/nejiu', '/admin.html']) {
    const { status } = await fetch(base + path);
    check(status === 404, `${path} expected 404, got ${status}`);
  }
  const login = (password) => ({ authorization: `Basic ${Buffer.from(`admin:${password}`).toString('base64')}` });
  const expectStatus = async (expected, method, path, headers = {}, body) => {
    const { status } = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    check(status === expected, `${method} ${path} expected ${expected}, got ${status}`);
  };
  const adminRoutes = [['GET', '/admin'], ['GET', '/api/orders'], ['PATCH', `/api/orders/${order.id}/status`, { status: 'confirmed' }], ['PATCH', `/api/orders/${order.order_number}/payment-status`, { status: 'paid' }], ['PATCH', '/api/products/3/availability', { isAvailable: true }]];
  for (const [method, path, body] of adminRoutes) {
    await expectStatus(401, method, path, {}, body);
    await expectStatus(401, method, path, login('wrong'), body);
    await expectStatus(200, method, path, login(adminPassword), body);
  }
  for (const id of [order.id, `0${order.id}`, `${order.id}.0`, `${order.order_number}/${order.id}`]) await expectStatus(404, 'GET', `/api/orders/${id}`);
  await expectStatus(404, 'POST', `/api/orders/${order.id}/payment`);
  await expectStatus(200, 'GET', `/api/orders/${order.id}`, login(adminPassword));
  await expectStatus(200, 'GET', `/api/orders/${order.order_number}`);
  const loadCatalog = async () => (await (await fetch(`${base}/api/products`)).json()).products;
  const catalog = await loadCatalog();
  const productNamed = (name, list = catalog) => list.find((product) => product.name === name);
  const idsOf = (name, ...choices) => productNamed(name).options.flatMap((group) => group.choices).filter((choice) => choices.includes(choice.name)).map((choice) => choice.id);
  const orderItem = (name, options, rest = {}, body = {}) => post({ ...common, orderType: 'pickup', items: [{ id: productNamed(name).id, quantity: 1, options, ...rest }], ...body });
  const saved = async (response) => (await response.json()).order;
  const same = (actual, expected, label) => check(JSON.stringify(actual) === JSON.stringify(expected), `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);

  same(catalog.length, 69, 'menu size');
  const spicy = await saved(await orderItem('NASI GORENG KARE', idsOf('NASI GORENG KARE', 'Level 2', 'Telur', 'Beef Slice'), { quantity: 2, note: ' tanpa acar ' }, { expectedTotal: 122000 }));
  same([spicy.total, spicy.items[0].basePrice, spicy.items[0].unitPrice, spicy.items[0].note], [122000, 40500, 61000, 'tanpa acar'], 'paid toppings');
  same(spicy.items[0].options, 'Level Pedas: Level 2, Extra Topping: Telur (+Rp5.000), Extra Topping: Beef Slice (+Rp15.500)', 'option text');
  same((await saved(await orderItem('NASI GORENG KARE'))).items[0].options, 'Level Pedas: Tidak Pedas', 'defaults when options are omitted');
  same((await saved(await orderItem('AMERICANO', idsOf('AMERICANO', 'Hot', 'Less Sugar')))).items[0].options, 'Temperature: Hot, Sugar Level: Less Sugar', 'hot drink needs no ice level');
  const refused = {
    'missing required group': orderItem('AMERICANO', []),
    'ice level on a hot drink': orderItem('AMERICANO', idsOf('AMERICANO', 'Hot', 'Normal Sugar', 'Less Ice')),
    'missing ice level': orderItem('AMERICANO', idsOf('AMERICANO', 'Ice', 'Normal Sugar')),
    'two spice levels': orderItem('NASI GORENG KARE', idsOf('NASI GORENG KARE', 'Level 1', 'Level 2')),
    'option of another product': orderItem('NASI GORENG KARE', [...idsOf('NASI GORENG KARE', 'Level 1'), ...idsOf('AMERICANO', 'Hot')]),
    'same topping twice': orderItem('NASI GORENG KARE', [...idsOf('NASI GORENG KARE', 'Level 1', 'Telur'), ...idsOf('NASI GORENG KARE', 'Telur')]),
    'stale total': orderItem('NASI GORENG KARE', idsOf('NASI GORENG KARE', 'Level 1'), {}, { expectedTotal: 1 })
  };
  for (const [label, response] of Object.entries(refused)) same((await response).status, 400, label);

  const adminFetch = (method, path, body, type = 'application/json') => fetch(base + path, { method, headers: { ...login(adminPassword), 'content-type': type }, body: body && JSON.stringify(body) });
  const group = { name: 'Extra Shot Tes', min: 0, max: 1, isActive: true, dependsOn: null, choices: [{ name: 'Shot', price: 7000, isActive: true, isDefault: false }], productIds: [productNamed('AMERICANO').id] };
  for (const [method, path] of [['GET', '/api/admin/menu'], ['POST', '/api/admin/groups'], ['PUT', '/api/admin/groups/1'], ['DELETE', '/api/admin/groups/1'], ['PATCH', '/api/admin/products/3']]) await expectStatus(401, method, path, {}, method === 'GET' ? undefined : group);
  same((await adminFetch('POST', '/api/admin/groups', group, 'text/plain')).status, 415, 'cross-site style post');
  const broken = { 'active without price': { choices: [{ name: 'Shot', price: null, isActive: true }] }, 'min above max': { min: 2 }, 'negative price': { choices: [{ name: 'Shot', price: -1, isActive: true }] }, 'unknown product': { productIds: [999999] }, 'no name': { name: ' ' } };
  for (const [label, change] of Object.entries(broken)) same((await adminFetch('POST', '/api/admin/groups', { ...group, ...change })).status, 400, label);
  const created = (await (await adminFetch('POST', '/api/admin/groups', group)).json()).group;
  const shotIds = async () => productNamed('AMERICANO', await loadCatalog()).options.filter((entry) => entry.id === created.id).flatMap((entry) => entry.choices.map((choice) => choice.id));
  same(await shotIds(), [created.choices[0].id], 'new group shows on its product');
  same((await loadCatalog()).filter((product) => product.options.some((entry) => entry.id === created.id)).length, 1, 'new group shows only there');
  const withShot = [...idsOf('AMERICANO', 'Hot', 'Normal Sugar'), created.choices[0].id];
  same((await saved(await orderItem('AMERICANO', withShot))).total, 34500, 'new paid choice is charged');
  await adminFetch('PUT', `/api/admin/groups/${created.id}`, { ...created, choices: [{ ...created.choices[0], price: 9000 }] });
  same((await saved(await orderItem('AMERICANO', withShot))).total, 36500, 'edited price is charged');
  await adminFetch('PUT', `/api/admin/groups/${created.id}`, { ...created, isActive: false });
  same([await shotIds(), (await orderItem('AMERICANO', withShot)).status], [[], 400], 'disabled group');
  same([(await adminFetch('DELETE', `/api/admin/groups/${created.id}`)).status, (await adminFetch('DELETE', `/api/admin/groups/${created.id}`)).status], [200, 404], 'delete group');
  const setStock = (isAvailable) => adminFetch('PATCH', `/api/products/${productNamed('TELUR').id}/availability`, { isAvailable });
  await setStock(false);
  same(productNamed('YAKIMESHI', await loadCatalog()).options.at(-1).choices.map((choice) => choice.name), ['Beef Slice'], 'sold out topping disappears');
  await setStock(true);
  for (const { image } of catalog.filter(({ image }) => image.startsWith('/'))) await expectStatus(200, 'GET', image);
  const badUrl = await fetch(`${base}//`);
  check(badUrl.status === 400, `bad URL expected 400, got ${badUrl.status}`);
  const orders = await fetch(`${base}/api/orders`, { headers: { ...login(adminPassword), origin: 'https://other.example' } });
  check(orders.status === 200 && !orders.headers.has('access-control-allow-origin'), 'orders must not be readable cross-origin');
  const listed = (await orders.json()).orders.find(({ id }) => id === order.id);
  check(listed.items.length === 1 && listed.payment_status === 'paid' && listed.nextStatuses.join() === 'preparing,cancelled', 'admin list must include items and next statuses');
  console.log(failures ? `${failures} checks failed` : 'All checks passed');
} finally {
  const stopped = new Promise((resolve) => server.once('exit', resolve));
  server.kill();
  await stopped;
  rmSync(dataDir, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;
