import { readFileSync } from 'node:fs';

const seedFile = new URL('../seed/options.json', import.meta.url);

// Creates the option tables. seed/options.json fills them once; after that the admin page owns the data.
export function setupMenuGroups(db) {
  const isNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'option_groups'").get();
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS option_groups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        min_select INTEGER NOT NULL CHECK (min_select >= 0),
        max_select INTEGER NOT NULL CHECK (max_select >= 1 AND max_select >= min_select),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        depends_on INTEGER REFERENCES option_choices(id) ON DELETE SET NULL
      );
      CREATE TABLE IF NOT EXISTS option_choices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id INTEGER NOT NULL REFERENCES option_groups(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        price INTEGER CHECK (price >= 0),
        product_id INTEGER REFERENCES products(id),
        is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS product_option_groups (
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        group_id INTEGER NOT NULL REFERENCES option_groups(id) ON DELETE CASCADE,
        PRIMARY KEY (product_id, group_id)
      );
    `);
    if (isNew) seed(db);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function seed(db) {
  const productId = (name) => {
    const row = db.prepare('SELECT id FROM products WHERE name = ? AND is_available = 1').get(name);
    if (!row) throw new Error(`seed/options.json: produk ${name} tidak ada`);
    return row.id;
  };
  for (const group of JSON.parse(readFileSync(seedFile, 'utf8'))) {
    const dependsOn = group.dependsOn
      ? db.prepare('SELECT c.id FROM option_choices c JOIN option_groups g ON g.id = c.group_id WHERE g.name = ? AND c.name = ?').get(...group.dependsOn).id
      : null;
    writeGroup(db, null, {
      name: group.name, min: group.min, max: group.max, isActive: group.active, dependsOn,
      choices: group.choices.map((choice) => ({ name: choice.name, price: choice.price ?? null, productId: choice.product ? productId(choice.product) : null, isDefault: Boolean(choice.default), isActive: Boolean(choice.product) || choice.price !== null })),
      productIds: group.products.map(productId)
    });
  }
}

const allChoices = (db) => db.prepare(`
  SELECT c.id, c.group_id AS groupId, c.name, COALESCE(p.price, c.price) AS price, c.product_id AS productId,
    c.is_default AS isDefault, c.is_active AS isActive, COALESCE(p.is_available, 1) AS inStock
  FROM option_choices c LEFT JOIN products p ON p.id = c.product_id ORDER BY c.group_id, c.sort_order, c.id`).all()
  .map((choice) => ({ ...choice, isDefault: Boolean(choice.isDefault), isActive: Boolean(choice.isActive), inStock: Boolean(choice.inStock) }));

const allGroups = (db) => db.prepare('SELECT id, name, min_select AS min, max_select AS max, is_active AS isActive, depends_on AS dependsOn FROM option_groups ORDER BY id').all()
  .map((group) => ({ ...group, isActive: Boolean(group.isActive) }));

// Everything, including drafts, for the admin page.
export function adminMenu(db) {
  const choices = allChoices(db);
  const links = db.prepare('SELECT product_id AS productId, group_id AS groupId FROM product_option_groups').all();
  return {
    groups: allGroups(db).map((group) => ({
      ...group,
      choices: choices.filter((choice) => choice.groupId === group.id),
      productIds: links.filter((link) => link.groupId === group.id).map((link) => link.productId)
    })),
    products: db.prepare("SELECT id, name, category, price, description FROM products WHERE image LIKE '/%' ORDER BY category, sort_order DESC").all()
  };
}

// Map of product id -> the groups a customer can use right now.
export function menuGroups(db) {
  const choices = allChoices(db);
  const usable = allGroups(db).filter((group) => group.isActive).map((group) => ({
    id: group.id, name: group.name, min: group.min, max: group.max, dependsOn: group.dependsOn,
    choices: choices.filter((choice) => choice.groupId === group.id && choice.isActive && choice.inStock && choice.price !== null)
      .map(({ id, name, price, isDefault }) => ({ id, name, price, isDefault }))
  })).filter((group) => group.choices.length >= Math.max(1, group.min));
  const byId = new Map(usable.map((group) => [group.id, group]));
  const parentOf = new Map(choices.map((choice) => [choice.id, choice.groupId]));
  const result = new Map();
  for (const { productId, groupId } of db.prepare('SELECT product_id AS productId, group_id AS groupId FROM product_option_groups ORDER BY group_id').all()) {
    if (!result.has(productId)) result.set(productId, []);
    if (byId.has(groupId)) result.get(productId).push(byId.get(groupId));
  }
  for (const [productId, groups] of result) {
    result.set(productId, groups.flatMap((group) => {
      const parent = groups.find((other) => other.id === parentOf.get(group.dependsOn));
      // "Only with Ice" means nothing for a product that has no Temperature choice, so the group always shows there.
      if (!parent) return [{ ...group, dependsOn: null }];
      return parent.choices.some((choice) => choice.id === group.dependsOn) ? [group] : [];
    }));
  }
  return result;
}

const whole = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

function checkGroup(db, id, body) {
  const name = String(body.name || '').trim();
  if (!name || name.length > 60) throw new Error('Nama grup wajib diisi, maksimal 60 huruf');
  if (!whole(body.min, 0, 20) || !whole(body.max, 1, 20) || body.min > body.max) throw new Error('Minimal dan maksimal pilihan tidak cocok');
  if (!Array.isArray(body.choices) || !body.choices.length || body.choices.length > 30) throw new Error('Isi 1 sampai 30 pilihan');
  const product = db.prepare('SELECT id FROM products WHERE id = ?');
  const choices = body.choices.map((choice) => {
    const label = String(choice.name || '').trim();
    const price = choice.price ?? null;
    const productId = choice.productId ?? null;
    if (!label || label.length > 60) throw new Error('Nama pilihan wajib diisi, maksimal 60 huruf');
    if (price !== null && !whole(price, 0, 10_000_000)) throw new Error(`Harga ${label} harus angka bulat, minimal 0`);
    if (productId !== null && !product.get(productId)) throw new Error(`Produk untuk ${label} tidak ada`);
    if (choice.isActive && price === null && productId === null) throw new Error(`Isi harga ${label} dulu. Tulis 0 kalau gratis.`);
    return { id: choice.id ?? null, name: label, price: productId === null ? price : null, productId, isDefault: Boolean(choice.isDefault), isActive: Boolean(choice.isActive) };
  });
  if (new Set(choices.map((choice) => choice.name.toLowerCase())).size !== choices.length) throw new Error('Ada nama pilihan yang sama');
  if (choices.filter((choice) => choice.isDefault).length > body.max) throw new Error('Pilihan bawaan lebih banyak dari maksimal');
  if (body.isActive && choices.filter((choice) => choice.isActive).length < Math.max(1, body.min)) throw new Error('Pilihan yang nyala kurang dari jumlah minimal');
  const dependsOn = body.dependsOn ?? null;
  if (dependsOn !== null) {
    const parent = db.prepare('SELECT g.id, g.depends_on AS dependsOn FROM option_choices c JOIN option_groups g ON g.id = c.group_id WHERE c.id = ?').get(dependsOn);
    const hasChildren = id !== null && db.prepare('SELECT 1 FROM option_groups WHERE depends_on IN (SELECT id FROM option_choices WHERE group_id = ?)').get(id);
    if (!parent || parent.id === id || parent.dependsOn !== null || hasChildren) throw new Error('Syarat tampil tidak bisa dipakai untuk grup ini');
  }
  if (!Array.isArray(body.productIds) || body.productIds.some((productId) => !product.get(productId))) throw new Error('Daftar menu tidak valid');
  return { name, min: body.min, max: body.max, isActive: Boolean(body.isActive), dependsOn, choices, productIds: [...new Set(body.productIds)] };
}

function writeGroup(db, id, group) {
  const values = [group.name, group.min, group.max, group.isActive ? 1 : 0, group.dependsOn];
  if (id === null) id = Number(db.prepare('INSERT INTO option_groups (name, min_select, max_select, is_active, depends_on) VALUES (?, ?, ?, ?, ?)').run(...values).lastInsertRowid);
  else db.prepare('UPDATE option_groups SET name = ?, min_select = ?, max_select = ?, is_active = ?, depends_on = ? WHERE id = ?').run(...values, id);
  const known = db.prepare('SELECT id FROM option_choices WHERE group_id = ?').all(id).map((row) => row.id);
  const kept = group.choices.map((choice) => choice.id).filter((choiceId) => choiceId);
  if (kept.some((choiceId) => !known.includes(choiceId)) || new Set(kept).size !== kept.length) throw new Error('Pilihan bukan milik grup ini');
  for (const choiceId of known.filter((choiceId) => !kept.includes(choiceId))) db.prepare('DELETE FROM option_choices WHERE id = ?').run(choiceId);
  group.choices.forEach((choice, index) => {
    const row = [choice.name, choice.price, choice.productId, choice.isDefault ? 1 : 0, choice.isActive ? 1 : 0, index];
    if (choice.id) db.prepare('UPDATE option_choices SET name = ?, price = ?, product_id = ?, is_default = ?, is_active = ?, sort_order = ? WHERE id = ?').run(...row, choice.id);
    else db.prepare('INSERT INTO option_choices (name, price, product_id, is_default, is_active, sort_order, group_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...row, id);
  });
  db.prepare('DELETE FROM product_option_groups WHERE group_id = ?').run(id);
  for (const productId of group.productIds) db.prepare('INSERT INTO product_option_groups (product_id, group_id) VALUES (?, ?)').run(productId, id);
  return id;
}

// id null creates a group. Returns null when the group does not exist.
export function saveGroup(db, id, body) {
  if (id !== null && !db.prepare('SELECT 1 FROM option_groups WHERE id = ?').get(id)) return null;
  const group = checkGroup(db, id, body);
  db.exec('BEGIN');
  try {
    const savedId = writeGroup(db, id, group);
    db.exec('COMMIT');
    return adminMenu(db).groups.find((entry) => entry.id === savedId);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export const deleteGroup = (db, id) => db.prepare('DELETE FROM option_groups WHERE id = ?').run(id).changes > 0;
