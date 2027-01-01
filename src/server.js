import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parse as parseForm } from 'node:querystring';
import { defaultIds, resolveOptions } from '../public/assets/options.js';
import { adminMenu, deleteGroup, menuGroups, saveGroup, setupMenuGroups } from './menu-groups.js';

const sourceDir = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(sourceDir);

function loadEnv() {
  const envPath = join(projectRoot, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '').trim();
  }
}

loadEnv();
const port = Number(process.env.PORT || 3014);
const adminPassword = process.env.ADMIN_PASSWORD || '';
const duitkuMerchantCode = process.env.DUITKU_MERCHANT_CODE || '';
const duitkuApiKey = process.env.DUITKU_API_KEY || '';
const duitkuPaymentMethod = process.env.DUITKU_PAYMENT_METHOD || 'SP';
const duitkuProduction = process.env.DUITKU_IS_PRODUCTION === 'true';
const duitkuHost = duitkuProduction ? 'passport.duitku.com' : 'sandbox.duitku.com';
const duitkuRequestUrl = `https://${duitkuHost}/webapi/api/merchant/v2/inquiry`;
const duitkuReturnUrl = process.env.DUITKU_RETURN_URL || `http://localhost:${port}/payment/return`;
const duitkuCallbackUrl = process.env.DUITKU_CALLBACK_URL || `http://localhost:${port}/api/payments/duitku/callback`;
const hasDuitkuKeys = Boolean(duitkuMerchantCode && duitkuApiKey);
const dbPath = process.env.DATABASE_PATH || join(projectRoot, 'data', 'coffee-shop.db');
// Only this folder is served. Keep .env, the database and server code out of it.
const publicRoot = join(projectRoot, 'public');

mkdirSync(dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0),
    emoji TEXT NOT NULL,
    image TEXT NOT NULL,
    tag TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL,
    is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT NOT NULL UNIQUE,
    customer_id INTEGER,
    customer_name TEXT NOT NULL,
    customer_email TEXT,
    customer_phone TEXT NOT NULL,
    order_type TEXT NOT NULL DEFAULT 'pickup' CHECK (order_type IN ('pickup', 'delivery')),
    delivery_address TEXT,
    notes TEXT,
    subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
    discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
    delivery_fee INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
    total INTEGER NOT NULL CHECK (total >= 0),
    payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'pending', 'paid', 'failed', 'refunded')),
    order_status TEXT NOT NULL DEFAULT 'pending' CHECK (order_status IN ('pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id)
  );

  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL UNIQUE,
    provider TEXT NOT NULL,
    provider_transaction_id TEXT,
    method TEXT,
    amount INTEGER NOT NULL CHECK (amount >= 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'refunded')),
    raw_reference TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
  );
`);

const orderColumns = db.prepare('PRAGMA table_info(orders)').all().map((column) => column.name);
if (!orderColumns.includes('delivery_address')) db.exec('ALTER TABLE orders ADD COLUMN delivery_address TEXT');
const ordersSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'").get().sql;
if (!ordersSchema.includes("'expired'")) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    PRAGMA legacy_alter_table = ON;
    BEGIN;
    ALTER TABLE orders RENAME TO orders_legacy;
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER,
      customer_name TEXT NOT NULL,
      customer_email TEXT,
      customer_phone TEXT NOT NULL,
      order_type TEXT NOT NULL DEFAULT 'pickup' CHECK (order_type IN ('pickup', 'delivery')),
      delivery_address TEXT,
      notes TEXT,
      subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
      discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
      delivery_fee INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
      total INTEGER NOT NULL CHECK (total >= 0),
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'pending', 'paid', 'failed', 'expired', 'refunded')),
      order_status TEXT NOT NULL DEFAULT 'pending' CHECK (order_status IN ('pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
    );
    INSERT INTO orders (id, order_number, customer_id, customer_name, customer_email, customer_phone, order_type, delivery_address, notes, subtotal, discount, delivery_fee, total, payment_status, order_status, created_at, updated_at)
      SELECT id, order_number, customer_id, customer_name, customer_email, COALESCE(customer_phone, ''), order_type, delivery_address, notes, subtotal, discount, delivery_fee, total, payment_status, order_status, created_at, updated_at FROM orders_legacy;
    DROP TABLE orders_legacy;
    COMMIT;
    PRAGMA legacy_alter_table = OFF;
    PRAGMA foreign_keys = ON;
  `);
}

const paymentsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payments'").get()?.sql || '';
if (!paymentsSchema.includes("'expired'")) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN;
    ALTER TABLE payments RENAME TO payments_legacy;
    CREATE TABLE payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL UNIQUE,
      provider TEXT NOT NULL,
      provider_transaction_id TEXT,
      method TEXT,
      amount INTEGER NOT NULL CHECK (amount >= 0),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'refunded')),
      raw_reference TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    );
    INSERT INTO payments (id, order_id, provider, provider_transaction_id, method, amount, status, raw_reference, created_at, updated_at)
      SELECT id, order_id, provider, provider_transaction_id, method, amount, status, raw_reference, created_at, updated_at FROM payments_legacy;
    DROP TABLE payments_legacy;
    COMMIT;
    PRAGMA foreign_keys = ON;
  `);
}

const seedProducts = JSON.parse(readFileSync(join(projectRoot, 'seed', 'menu.json'), 'utf8'));
const productCount = db.prepare('SELECT COUNT(*) AS count FROM products').get().count;
if (productCount === 0 || productCount < seedProducts.length) {
  db.exec('BEGIN');
  try {
    const insert = db.prepare('INSERT OR IGNORE INTO products (name, category, price, emoji, image, tag, sort_order, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    seedProducts.forEach((product) => insert.run(product.name, product.category, product.price, product.emoji, product.image, product.tag, product.date, product.description));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
// Reference catalog is imported once; existing order prices remain snapshots.

const itemColumns = db.prepare('PRAGMA table_info(order_items)').all().map((column) => column.name);
for (const [column, type] of [['options', 'TEXT'], ['note', 'TEXT'], ['base_price', 'INTEGER']]) if (!itemColumns.includes(column)) db.exec(`ALTER TABLE order_items ADD COLUMN ${column} ${type}`);
setupMenuGroups(db);

const productFields = 'id, name, category, price, emoji, image, tag, sort_order AS date, description, is_available AS isAvailable';
const orderStatuses = new Set(['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled']);
const orderStatusTransitions = new Map([
  ['pending', new Set(['confirmed', 'cancelled'])],
  ['confirmed', new Set(['preparing', 'cancelled'])],
  ['preparing', new Set(['ready', 'cancelled'])],
  ['ready', new Set(['completed'])],
  ['completed', new Set()],
  ['cancelled', new Set()]
]);
const paymentStatuses = new Set(['unpaid', 'pending', 'paid', 'failed', 'expired', 'refunded']);
const orderTypes = new Set(['pickup', 'delivery']);
const phonePattern = /^(?:\\+62|62|0)8[1-9][0-9]{6,11}$/;
const json = (value) => JSON.stringify(value);
const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }); res.end(json(body)); };
const badRequest = (res, message) => send(res, 400, { error: message });

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (raw.length > 1_000_000) throw new Error('Request terlalu besar');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new Error('Body harus berupa JSON valid'); }
}

function productList(url) {
  const search = (url.searchParams.get('search') || '').trim();
  const category = url.searchParams.get('category');
  const sort = url.searchParams.get('sort') || 'newest';
  const clauses = ['is_available = 1'];
  const params = [];
  if (search) { clauses.push('(name LIKE ? OR category LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }
  if (category && category !== 'All Products') { clauses.push('category = ?'); params.push(category); }
  const order = sort === 'oldest' ? 'sort_order ASC' : sort === 'high' ? 'price DESC' : sort === 'low' ? 'price ASC' : 'sort_order DESC';
  const groups = menuGroups(db);
  return db.prepare(`SELECT ${productFields} FROM products WHERE ${clauses.join(' AND ')} ORDER BY ${order}`).all(...params).map((product) => ({ ...product, options: groups.get(product.id) || [] }));
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) throw new Error('Items order tidak valid');
  const getProduct = db.prepare('SELECT id, name, price, is_available AS isAvailable FROM products WHERE id = ?');
  const groups = menuGroups(db);
  return items.map((item) => {
    const id = Number(item.id);
    const quantity = Number(item.quantity ?? item.qty);
    if (!Number.isInteger(id) || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new Error('Produk atau quantity tidak valid');
    const product = getProduct.get(id);
    if (!product || !product.isAvailable) throw new Error(`Produk ${id} tidak tersedia`);
    const available = groups.get(product.id) || [];
    const ids = item.options ?? defaultIds(available);
    if (!Array.isArray(ids)) throw new Error('Pilihan menu tidak valid');
    const { error, picked, extra } = resolveOptions(available, ids);
    if (error) throw new Error(`${product.name}: ${error}`);
    const price = product.price + extra;
    return {
      ...product, basePrice: product.price, price, quantity, subtotal: price * quantity,
      options: picked.map((choice) => `${choice.group}: ${choice.name}${choice.price ? ` (+Rp${choice.price.toLocaleString('id-ID')})` : ''}`).join(', ') || null,
      note: String(item.note || '').trim().slice(0, 200) || null
    };
  });
}

function createOrder(body) {
  const customer = body.customer || {};
  const name = String(customer.name || '').trim();
  const email = String(customer.email || '').trim() || null;
  const phone = String(customer.phone || '').trim();
  const orderType = body.orderType || 'pickup';
  const deliveryAddress = String(body.deliveryAddress || '').trim();
  if (name.length < 2 || name.length > 100) throw new Error('Nama pelanggan wajib diisi');
  if (email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) throw new Error('Email tidak valid');
  if (!phonePattern.test(phone)) throw new Error('Nomor WhatsApp tidak valid');
  if (!orderTypes.has(orderType)) throw new Error('Tipe order tidak valid');
  if (orderType === 'delivery' && (deliveryAddress.length < 10 || deliveryAddress.length > 500)) throw new Error('Alamat delivery wajib diisi');
  if (orderType === 'pickup' && deliveryAddress) throw new Error('Alamat delivery hanya untuk order delivery');
  const items = validateItems(body.items);
  const subtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
  if (body.expectedTotal !== undefined && body.expectedTotal !== subtotal) throw new Error('Harga menu baru saja berubah. Cek lagi totalnya, lalu kirim ulang.');
  const notes = String(body.notes || '').trim().slice(0, 500) || null;
  const orderNumber = `SC-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;
  db.exec('BEGIN');
  try {
    let customerId = null;
    if (email || phone) {
      const existing = db.prepare('SELECT id FROM customers WHERE (email IS NOT NULL AND email = ?) OR (phone IS NOT NULL AND phone = ?) LIMIT 1').get(email || '', phone || '');
      customerId = existing?.id || db.prepare('INSERT INTO customers (name, email, phone) VALUES (?, ?, ?)').run(name, email, phone).lastInsertRowid;
    }
    const order = db.prepare('INSERT INTO orders (order_number, customer_id, customer_name, customer_email, customer_phone, order_type, delivery_address, notes, subtotal, total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(orderNumber, customerId, name, email, phone, orderType, deliveryAddress || null, notes, subtotal, subtotal);
    const insertItem = db.prepare('INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, options, note, base_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    items.forEach((item) => insertItem.run(order.lastInsertRowid, item.id, item.name, item.price, item.quantity, item.subtotal, item.options, item.note, item.basePrice));
    db.exec('COMMIT');
    return getOrder(order.lastInsertRowid);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function getOrder(idOrNumber) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ? OR order_number = ?').get(idOrNumber, String(idOrNumber));
  if (!order) return null;
  order.items = db.prepare('SELECT id, product_id AS productId, product_name AS name, unit_price AS unitPrice, quantity, subtotal, options, note, base_price AS basePrice FROM order_items WHERE order_id = ?').all(order.id);
  return order;
}

function duitkuRequest(body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const request = httpsRequest({
      hostname: duitkuHost,
      path: '/webapi/api/merchant/v2/inquiry',
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, (response) => {
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { raw += chunk; });
      response.on('end', () => {
        let data;
        try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw }; }
        if (response.statusCode >= 400) return reject(new Error(`Duitku HTTP ${response.statusCode}: ${data.statusMessage || data.message || raw}`));
        if (data.statusCode && data.statusCode !== '00') return reject(new Error(`Duitku: ${data.statusMessage || data.statusCode}`));
        resolve(data);
      });
    });
    request.on('error', reject);
    request.setTimeout(15_000, () => request.destroy(new Error('Duitku timeout')));
    request.end(payload);
  });
}

function duitkuSignatureValid(body) {
  if (!duitkuApiKey || !body.merchantCode || !body.amount || !body.merchantOrderId || !body.signature) return false;
  const expected = createHmac('sha256', duitkuApiKey).update(`${body.merchantCode}${body.amount}${body.merchantOrderId}`).digest('hex');
  const received = String(body.signature).toLowerCase();
  return expected.length === received.length && timingSafeEqual(Buffer.from(expected), Buffer.from(received));
}

function isAdmin(req) {
  if (!adminPassword) return false;
  const [scheme, encoded = ''] = (req.headers.authorization || '').split(' ');
  if (scheme.toLowerCase() !== 'basic') return false;
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(Buffer.from(encoded, 'base64')), digest(`admin:${adminPassword}`));
}

// Sends the refusal and returns true when the request may not continue.
function blockedForPublic(req, res, pathname) {
  const adminRoute = pathname.startsWith('/api/admin/') || req.method === 'PATCH' || pathname === '/admin' || (req.method === 'GET' && pathname === '/api/orders');
  // Row ids are guessable, so customers may only use the full order number.
  const hiddenOrder = pathname.startsWith('/api/orders/') && !/^\/api\/orders\/SC-[\d-]+(\/payment)?$/.test(pathname);
  if (!(adminRoute || hiddenOrder) || isAdmin(req)) return false;
  if (!adminRoute) send(res, 404, { error: 'Order tidak ditemukan' });
  else if (!adminPassword) send(res, 503, { error: 'Admin belum aktif. Isi ADMIN_PASSWORD di .env, lalu restart server.' });
  // shortcut: no limit on password guesses, add one (and HTTPS) before the server is reachable from outside this PC.
  else send(res, 401, { error: 'Login admin diperlukan' }, { 'WWW-Authenticate': 'Basic realm="Nejiu Coffee Admin", charset="UTF-8"' });
  return true;
}

async function adminApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/admin/menu') return send(res, 200, adminMenu(db));
  // JSON only: browsers then ask permission first, so another website cannot post with the saved admin login.
  if (req.method !== 'DELETE' && !(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Kirim data sebagai JSON' });
  if (req.method === 'POST' && pathname === '/api/admin/groups') return send(res, 201, { group: saveGroup(db, null, await readBody(req)) });
  const [, kind, id] = pathname.match(/^\/api\/admin\/(groups|products)\/(\d+)$/) || [];
  if (kind === 'groups' && req.method === 'PUT') {
    const group = saveGroup(db, Number(id), await readBody(req));
    return group ? send(res, 200, { group }) : send(res, 404, { error: 'Grup tidak ditemukan' });
  }
  if (kind === 'groups' && req.method === 'DELETE') return deleteGroup(db, Number(id)) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Grup tidak ditemukan' });
  if (kind === 'products' && req.method === 'PATCH') {
    const { description } = await readBody(req);
    if (typeof description !== 'string' || description.trim().length > 300) return badRequest(res, 'Deskripsi maksimal 300 huruf');
    const { changes } = db.prepare('UPDATE products SET description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(description.trim(), id);
    return changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Produk tidak ditemukan' });
  }
  return send(res, 404, { error: 'Not found' });
}

function serveStatic(req, res, pathname) {
  let requested;
  try { requested = decodeURIComponent(pathname === '/' ? '/index.html' : pathname); } catch { return send(res, 400, { error: 'Invalid URL' }); }
  const filePath = join(publicRoot, requested);
  if (!filePath.startsWith(publicRoot + sep) || !existsSync(filePath)) return send(res, 404, { error: 'Not found' });
  try { const content = readFileSync(filePath); res.writeHead(200, { 'Content-Type': { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }[extname(filePath)] || 'application/octet-stream' }); res.end(content); } catch { send(res, 404, { error: 'Not found' }); }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (blockedForPublic(req, res, url.pathname)) return;
    if (req.method === 'GET' && url.pathname === '/admin') {
      const page = readFileSync(join(sourceDir, 'admin.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
      return res.end(page);
    }
    if (url.pathname.startsWith('/api/admin/')) return await adminApi(req, res, url.pathname);
    if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, database: dbPath });
    if (req.method === 'GET' && url.pathname === '/api/products') return send(res, 200, { products: productList(url) });
    if (req.method === 'GET' && url.pathname === '/api/categories') return send(res, 200, { categories: db.prepare('SELECT DISTINCT category FROM products WHERE is_available = 1 ORDER BY category').all().map((row) => row.category) });
    if (req.method === 'GET' && url.pathname === '/api/orders') return send(res, 200, { orders: db.prepare('SELECT id FROM orders ORDER BY created_at DESC, id DESC LIMIT 100').all().map(({ id }) => { const order = getOrder(id); return { ...order, nextStatuses: [...orderStatusTransitions.get(order.order_status)] }; }) });
    if (req.method === 'GET' && url.pathname === '/api/payment/config') return send(res, 200, { provider: 'duitku', enabled: hasDuitkuKeys, production: duitkuProduction });
    if (req.method === 'GET' && url.pathname === '/payment/return') return serveStatic(req, res, '/index.html');
    if (req.method === 'GET' && url.pathname.startsWith('/api/orders/')) { const order = getOrder(url.pathname.split('/').pop()); return order ? send(res, 200, { order }) : send(res, 404, { error: 'Order tidak ditemukan' }); }
    if (req.method === 'POST' && url.pathname === '/api/orders') return send(res, 201, { order: createOrder(await readBody(req)) });
    if (req.method === 'POST' && /^\/api\/orders\/[^/]+\/payment$/.test(url.pathname)) {
      const order = getOrder(decodeURIComponent(url.pathname.split('/')[3]));
      if (!order) return send(res, 404, { error: 'Order tidak ditemukan' });
      if (!hasDuitkuKeys) return send(res, 503, { error: 'Duitku belum dikonfigurasi. Isi DUITKU_MERCHANT_CODE dan DUITKU_API_KEY.' });
      if (order.payment_status === 'paid') return badRequest(res, 'Order sudah dibayar');
      if (order.order_status === 'cancelled') return badRequest(res, 'Order sudah dibatalkan');
      const signature = createHmac('sha256', duitkuApiKey).update(`${duitkuMerchantCode}${order.order_number}${order.total}`).digest('hex');
      const transaction = await duitkuRequest({ merchantCode: duitkuMerchantCode, paymentAmount: order.total, paymentMethod: duitkuPaymentMethod, merchantOrderId: order.order_number, productDetails: order.items.map((item) => `${item.quantity}x ${item.name}`).join(', '), email: order.customer_email || 'customer@example.com', customerVaName: order.customer_name, phoneNumber: order.customer_phone, returnUrl: duitkuReturnUrl, callbackUrl: duitkuCallbackUrl, signature, itemDetails: order.items.map((item) => ({ name: item.name, price: item.unitPrice, quantity: item.quantity })) });
      db.prepare("UPDATE orders SET payment_status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(order.id);
      db.prepare("INSERT INTO payments (order_id, provider, provider_transaction_id, method, amount, status, raw_reference) VALUES (?, 'duitku', ?, ?, ?, 'pending', ?) ON CONFLICT(order_id) DO UPDATE SET provider = 'duitku', provider_transaction_id = excluded.provider_transaction_id, method = excluded.method, amount = excluded.amount, status = 'pending', raw_reference = excluded.raw_reference, updated_at = CURRENT_TIMESTAMP").run(order.id, transaction.reference || null, duitkuPaymentMethod, order.total, JSON.stringify(transaction));
      return send(res, 200, { orderNumber: order.order_number, paymentUrl: transaction.paymentUrl, reference: transaction.reference, qrString: transaction.qrString || null, vaNumber: transaction.vaNumber || null });
    }
    if (req.method === 'POST' && url.pathname === '/api/payments/duitku/callback') {
      const raw = await readBody(req);
      const body = typeof raw === 'string' ? parseForm(raw) : raw;
      if (!duitkuSignatureValid(body)) return send(res, 401, { error: 'Signature Duitku tidak valid' });
      const order = getOrder(body.merchantOrderId);
      if (!order) return send(res, 404, { error: 'Order tidak ditemukan' });
      const paymentStatus = body.resultCode === '00' ? 'paid' : body.resultCode === '02' ? 'expired' : body.resultCode === '01' ? 'pending' : 'failed';
      db.prepare("INSERT INTO payments (order_id, provider, provider_transaction_id, method, amount, status, raw_reference) VALUES (?, 'duitku', ?, ?, ?, ?, ?) ON CONFLICT(order_id) DO UPDATE SET provider = 'duitku', provider_transaction_id = excluded.provider_transaction_id, method = excluded.method, amount = excluded.amount, status = excluded.status, raw_reference = excluded.raw_reference, updated_at = CURRENT_TIMESTAMP").run(order.id, body.reference || null, body.paymentCode || null, Number(body.amount) || order.total, paymentStatus, JSON.stringify(body));
      db.prepare("UPDATE orders SET payment_status = ?, order_status = CASE WHEN ? IN ('failed', 'expired') THEN 'cancelled' ELSE order_status END, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(paymentStatus, paymentStatus, order.id);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'PATCH' && /^\/api\/orders\/[^/]+\/status$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const body = await readBody(req);
      if (!orderStatuses.has(body.status)) return badRequest(res, 'Status order tidak valid');
      const current = getOrder(id);
      if (!current) return send(res, 404, { error: 'Order tidak ditemukan' });
      if (!orderStatusTransitions.get(current.order_status)?.has(body.status)) return badRequest(res, `Perubahan status ${current.order_status} ke ${body.status} tidak diizinkan`);
      const result = db.prepare('UPDATE orders SET order_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? OR order_number = ?').run(body.status, id, id);
      return result.changes ? send(res, 200, { order: getOrder(id) }) : send(res, 404, { error: 'Order tidak ditemukan' });
    }
    if (req.method === 'PATCH' && /^\/api\/orders\/[^/]+\/payment-status$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const body = await readBody(req);
      if (!paymentStatuses.has(body.status)) return badRequest(res, 'Status pembayaran tidak valid');
      const current = getOrder(id);
      if (!current) return send(res, 404, { error: 'Order tidak ditemukan' });
      const result = db.prepare('UPDATE orders SET payment_status = ?, order_status = CASE WHEN ? IN (\'failed\', \'expired\', \'refunded\') THEN \'cancelled\' ELSE order_status END, updated_at = CURRENT_TIMESTAMP WHERE id = ? OR order_number = ?').run(body.status, body.status, id, id);
      return result.changes ? send(res, 200, { order: getOrder(id) }) : send(res, 404, { error: 'Order tidak ditemukan' });
    }
    if (req.method === 'PATCH' && /^\/api\/products\/\d+\/availability$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const body = await readBody(req); const available = body.isAvailable ? 1 : 0;
      const result = db.prepare('UPDATE products SET is_available = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(available, id);
      return result.changes ? send(res, 200, { product: db.prepare(`SELECT ${productFields} FROM products WHERE id = ?`).get(id) }) : send(res, 404, { error: 'Produk tidak ditemukan' });
    }
    if (req.method === 'GET') return serveStatic(req, res, url.pathname);
    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    console.error(error);
    return badRequest(res, error.message || 'Request gagal');
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Nejiu Coffee server: http://localhost:${port}`));
