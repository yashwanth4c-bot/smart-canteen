require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("./db");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  console.error("Missing JWT_SECRET in .env");
  process.exit(1);
}

const VALID_ROLES = new Set(["student", "admin"]);
const VALID_ORDER_STATUSES = new Set(["preparing", "ready", "completed", "cancelled"]);
const STATUS_TRANSITIONS = {
  preparing: ["ready", "completed", "cancelled"],
  ready: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ---------- Helpers ----------

function signToken(user) {
  return jwt.sign(
    { id: user.id, user_code: user.user_code, role: user.role },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function formatUser(row) {
  return {
    id: row.id,
    user_code: row.user_code,
    full_name: row.full_name,
    email: row.email,
    department: row.department,
    role: row.role,
    is_approved: Boolean(row.is_approved),
    created_at: row.created_at,
  };
}

function formatMenuItem(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    price: Number(row.price),
    stock: Number(row.stock),
    image_path: row.image_path,
    emoji: row.emoji,
    prep_minutes: Number(row.prep_minutes),
    prep_type: row.prep_type,
    is_available: Boolean(row.is_available),
  };
}

async function attachItemsToOrders(orders) {
  if (!orders.length) return [];
  const orderIds = orders.map((o) => o.id);
  const placeholders = orderIds.map(() => "?").join(",");
  const [items] = await pool.execute(
    `SELECT order_id, menu_item_id, item_name, unit_price, quantity
     FROM order_items
     WHERE order_id IN (${placeholders})
     ORDER BY id ASC`,
    orderIds
  );

  const grouped = new Map();
  for (const item of items) {
    if (!grouped.has(item.order_id)) grouped.set(item.order_id, []);
    grouped.get(item.order_id).push({
      menu_item_id: item.menu_item_id,
      item_name: item.item_name,
      unit_price: Number(item.unit_price),
      quantity: Number(item.quantity),
      line_total: Number((Math.round(Number(item.unit_price) * 100) * Number(item.quantity) / 100).toFixed(2)),
    });
  }

  return orders.map((o) => ({
    ...o,
    total_amount: Number(o.total_amount),
    est_prep_minutes: Number(o.est_prep_minutes),
    items: grouped.get(o.id) || [],
  }));
}

async function restoreOrderStock(conn, orderId) {
  const [items] = await conn.execute(
    "SELECT menu_item_id, quantity FROM order_items WHERE order_id = ?",
    [orderId]
  );
  for (const item of items) {
    await conn.execute(
      "UPDATE menu_items SET stock = stock + ? WHERE id = ?",
      [item.quantity, item.menu_item_id]
    );
  }
}

async function authRequired(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return res.status(401).json({ error: "Login required." });

    const payload = jwt.verify(token, JWT_SECRET);
    const [rows] = await pool.execute(
      `SELECT id, user_code, full_name, email, department, role, is_approved, created_at
       FROM users WHERE id = ? LIMIT 1`,
      [payload.id]
    );
    if (!rows.length) return res.status(401).json({ error: "Account not found." });
    if (!rows[0].is_approved) {
      return res.status(403).json({ error: "Account is pending admin approval." });
    }

    req.user = rows[0];
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired session. Please log in again." });
  }
}

function adminOnly(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ error: "Admin access required." });
  }
  next();
}

// ---------- Health & Canteen Status ----------

app.get("/api/health", async (req, res, next) => {
  try {
    await pool.execute("SELECT 1");
    res.json({ ok: true, database: "connected" });
  } catch (err) {
    next(err);
  }
});

app.get("/api/canteen/status", async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      "SELECT is_open, current_token, last_token_issued, updated_at FROM canteen_status WHERE id = 1"
    );
    if (!rows.length) {
      return res.status(404).json({ error: "Canteen status not initialized." });
    }
    const row = rows[0];
    res.json({
      is_open: Boolean(row.is_open),
      current_token: Number(row.current_token),
      last_token_issued: Number(row.last_token_issued),
      updated_at: row.updated_at,
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Auth ----------

app.post("/api/auth/register", async (req, res, next) => {
  try {
    const { user_code, full_name, email, department, password, role } = req.body || {};
    const cleanCode = String(user_code || "").trim().toUpperCase();
    const cleanName = String(full_name || "").trim();
    const cleanEmail = email ? String(email).trim().toLowerCase() : null;
    const cleanDept = String(department || "CSE").trim();
    const cleanRole = VALID_ROLES.has(role) ? role : "student";

    if (!cleanCode || !cleanName || !password) {
      return res.status(400).json({ error: "User code, full name, and password are required." });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters." });
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    const isApproved = cleanRole === "student" ? 1 : 0;

    const [result] = await pool.execute(
      `INSERT INTO users (user_code, full_name, email, department, role, password_hash, is_approved)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [cleanCode, cleanName, cleanEmail, cleanDept, cleanRole, passwordHash, isApproved]
    );

    const [created] = await pool.execute(
      `SELECT id, user_code, full_name, email, department, role, is_approved, created_at
       FROM users WHERE id = ?`,
      [result.insertId]
    );

    const user = formatUser(created[0]);
    if (!isApproved) {
      return res.status(201).json({
        message: "Admin registration submitted. An existing admin must approve your account before login.",
        user,
      });
    }

    return res.status(201).json({
      message: "Registration successful.",
      token: signToken(created[0]),
      user,
    });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "That user code or email is already registered." });
    }
    next(err);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const { user_code, email, identifier, password, role } = req.body || {};
    const loginId = String(user_code || identifier || email || "").trim();
    if (!loginId || !password) {
      return res.status(400).json({ error: "User code (or email) and password are required." });
    }

    const [rows] = await pool.execute(
      `SELECT id, user_code, full_name, email, department, role, password_hash, is_approved, created_at
       FROM users
       WHERE UPPER(user_code) = ? OR LOWER(email) = ?
       LIMIT 1`,
      [loginId.toUpperCase(), loginId.toLowerCase()]
    );

    if (!rows.length) {
      return res.status(401).json({ error: "Invalid credentials." });
    }

    const userRow = rows[0];
    const match = await bcrypt.compare(String(password), userRow.password_hash);
    if (!match) {
      return res.status(401).json({ error: "Invalid credentials." });
    }
    if (role && VALID_ROLES.has(role) && userRow.role !== role) {
      return res.status(403).json({ error: `This account is not a ${role} account.` });
    }
    if (!userRow.is_approved) {
      return res.status(403).json({ error: "Your account is pending admin approval." });
    }

    res.json({
      token: signToken(userRow),
      user: formatUser(userRow),
    });
  } catch (err) {
    next(err);
  }
});

app.get("/api/auth/me", authRequired, (req, res) => {
  res.json({ user: formatUser(req.user) });
});

// ---------- Menu ----------

app.get("/api/menu", async (req, res, next) => {
  try {
    const { category, available } = req.query;
    const conditions = [];
    const params = [];

    if (category && category !== "All") {
      conditions.push("category = ?");
      params.push(String(category));
    }
    if (available === "1") {
      conditions.push("is_available = 1");
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const [rows] = await pool.execute(
      `SELECT id, name, description, category, price, stock, image_path, emoji, prep_minutes, prep_type, is_available
       FROM menu_items ${whereClause}
       ORDER BY category ASC, id ASC`,
      params
    );

    res.json(rows.map(formatMenuItem));
  } catch (err) {
    next(err);
  }
});

app.post("/api/menu", authRequired, adminOnly, async (req, res, next) => {
  try {
    const {
      name,
      description = "",
      category,
      price,
      stock = 0,
      image_path = "images/default.png",
      emoji = "🍽️",
      prep_minutes = 5,
      prep_type = "Fresh",
      is_available = true,
    } = req.body || {};

    const cleanPrice = Number(price);
    const cleanStock = Number(stock);
    const cleanPrep = Number(prep_minutes);

    if (!String(name || "").trim() || !String(category || "").trim()) {
      return res.status(400).json({ error: "Name and category are required." });
    }
    if (!Number.isFinite(cleanPrice) || cleanPrice < 0) {
      return res.status(400).json({ error: "Price must be a valid non-negative number." });
    }
    if (!Number.isInteger(cleanStock) || cleanStock < 0) {
      return res.status(400).json({ error: "Stock must be a non-negative integer." });
    }
    if (!Number.isInteger(cleanPrep) || cleanPrep < 1) {
      return res.status(400).json({ error: "Prep minutes must be at least 1." });
    }

    const [result] = await pool.execute(
      `INSERT INTO menu_items
        (name, description, category, price, stock, image_path, emoji, prep_minutes, prep_type, is_available)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(name).trim(),
        String(description).trim(),
        String(category).trim(),
        cleanPrice.toFixed(2),
        cleanStock,
        String(image_path).trim(),
        String(emoji).trim(),
        cleanPrep,
        String(prep_type).trim(),
        is_available ? 1 : 0,
      ]
    );

    const [rows] = await pool.execute("SELECT * FROM menu_items WHERE id = ?", [result.insertId]);
    res.status(201).json(formatMenuItem(rows[0]));
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "A menu item with that name already exists." });
    }
    next(err);
  }
});

app.patch("/api/menu/:id", authRequired, adminOnly, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: "Invalid menu item ID." });
    }

    const body = req.body || {};
    const updates = [];
    const params = [];

    if (body.name !== undefined) {
      const val = String(body.name).trim();
      if (!val) return res.status(400).json({ error: "Name cannot be empty." });
      updates.push("name = ?");
      params.push(val);
    }
    if (body.description !== undefined) {
      updates.push("description = ?");
      params.push(String(body.description).trim());
    }
    if (body.category !== undefined) {
      const val = String(body.category).trim();
      if (!val) return res.status(400).json({ error: "Category cannot be empty." });
      updates.push("category = ?");
      params.push(val);
    }
    if (body.price !== undefined) {
      const val = Number(body.price);
      if (!Number.isFinite(val) || val < 0) {
        return res.status(400).json({ error: "Price must be a non-negative number." });
      }
      updates.push("price = ?");
      params.push(val.toFixed(2));
    }
    if (body.stock !== undefined) {
      const val = Number(body.stock);
      if (!Number.isInteger(val) || val < 0) {
        return res.status(400).json({ error: "Stock must be a non-negative integer." });
      }
      updates.push("stock = ?");
      params.push(val);
    }
    if (body.image_path !== undefined) {
      updates.push("image_path = ?");
      params.push(String(body.image_path).trim());
    }
    if (body.emoji !== undefined) {
      updates.push("emoji = ?");
      params.push(String(body.emoji).trim());
    }
    if (body.prep_minutes !== undefined) {
      const val = Number(body.prep_minutes);
      if (!Number.isInteger(val) || val < 1) {
        return res.status(400).json({ error: "Prep minutes must be at least 1." });
      }
      updates.push("prep_minutes = ?");
      params.push(val);
    }
    if (body.prep_type !== undefined) {
      updates.push("prep_type = ?");
      params.push(String(body.prep_type).trim());
    }
    if (body.is_available !== undefined) {
      updates.push("is_available = ?");
      params.push(body.is_available ? 1 : 0);
    }

    if (!updates.length) {
      return res.status(400).json({ error: "No valid fields provided to update." });
    }

    params.push(id);
    const [result] = await pool.execute(
      `UPDATE menu_items SET ${updates.join(", ")} WHERE id = ?`,
      params
    );
    if (!result.affectedRows) {
      return res.status(404).json({ error: "Menu item not found." });
    }

    const [rows] = await pool.execute("SELECT * FROM menu_items WHERE id = ?", [id]);
    res.json(formatMenuItem(rows[0]));
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "A menu item with that name already exists." });
    }
    next(err);
  }
});

app.delete("/api/menu/:id", authRequired, adminOnly, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: "Invalid menu item ID." });
    }

    const [result] = await pool.execute("DELETE FROM menu_items WHERE id = ?", [id]);
    if (!result.affectedRows) {
      return res.status(404).json({ error: "Menu item not found." });
    }
    res.json({ deleted: true, id });
  } catch (err) {
    if (err.code === "ER_ROW_IS_REFERENCED_2") {
      return res.status(409).json({
        error: "This item has past orders and cannot be deleted. Mark it unavailable instead.",
      });
    }
    next(err);
  }
});

// ---------- Orders (Student / Authenticated) ----------

app.post("/api/orders", authRequired, async (req, res, next) => {
  const { items } = req.body || {};
  if (!Array.isArray(items) || !items.length) {
    return res.status(400).json({ error: "Cart is empty." });
  }

  // Merge duplicate item IDs and validate quantities
  const qtyById = new Map();
  for (const entry of items) {
    const menuItemId = Number(entry.menu_item_id ?? entry.id);
    const qty = Number(entry.quantity);
    if (!Number.isInteger(menuItemId) || menuItemId < 1 || !Number.isInteger(qty) || qty < 1) {
      return res.status(400).json({ error: "Each item needs a valid ID and positive integer quantity." });
    }
    qtyById.set(menuItemId, (qtyById.get(menuItemId) || 0) + qty);
  }

  const itemIds = [...qtyById.keys()];
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [statusRows] = await conn.execute(
      "SELECT is_open, last_token_issued FROM canteen_status WHERE id = 1 FOR UPDATE"
    );
    if (!statusRows.length || !statusRows[0].is_open) {
      await conn.rollback();
      return res.status(403).json({ error: "Canteen is currently closed." });
    }

    const placeholders = itemIds.map(() => "?").join(",");
    const [menuRows] = await conn.execute(
      `SELECT id, name, price, stock, prep_minutes, is_available
       FROM menu_items
       WHERE id IN (${placeholders})
       FOR UPDATE`,
      itemIds
    );

    const menuMap = new Map(menuRows.map((m) => [m.id, m]));
    let totalPaise = 0;
    let estPrepMinutes = 0;

    for (const [menuItemId, qty] of qtyById.entries()) {
      const item = menuMap.get(menuItemId);
      if (!item) {
        await conn.rollback();
        return res.status(404).json({ error: `Menu item #${menuItemId} not found.` });
      }
      if (!item.is_available) {
        await conn.rollback();
        return res.status(400).json({ error: `${item.name} is currently unavailable.` });
      }
      if (item.stock < qty) {
        await conn.rollback();
        return res.status(400).json({
          error: `Only ${item.stock} ${item.name} left in stock.`,
        });
      }
      totalPaise += Math.round(Number(item.price) * 100) * qty;
      estPrepMinutes = Math.max(estPrepMinutes, Number(item.prep_minutes));
    }

    const tokenNumber = Number(statusRows[0].last_token_issued) + 1;
    const totalAmount = (totalPaise / 100).toFixed(2);

    await conn.execute(
      "UPDATE canteen_status SET last_token_issued = ? WHERE id = 1",
      [tokenNumber]
    );

    const [orderRes] = await conn.execute(
      `INSERT INTO orders (token_number, user_id, total_amount, status, est_prep_minutes)
       VALUES (?, ?, ?, 'preparing', ?)`,
      [tokenNumber, req.user.id, totalAmount, estPrepMinutes || 5]
    );
    const orderId = orderRes.insertId;

    for (const [menuItemId, qty] of qtyById.entries()) {
      const item = menuMap.get(menuItemId);
      await conn.execute(
        `INSERT INTO order_items (order_id, menu_item_id, item_name, unit_price, quantity)
         VALUES (?, ?, ?, ?, ?)`,
        [orderId, item.id, item.name, Number(item.price).toFixed(2), qty]
      );
      await conn.execute(
        "UPDATE menu_items SET stock = stock - ? WHERE id = ?",
        [qty, item.id]
      );
    }

    await conn.commit();

    const [createdRows] = await pool.execute(
      `SELECT id, token_number, user_id, total_amount, status, est_prep_minutes, placed_at, updated_at
       FROM orders WHERE id = ?`,
      [orderId]
    );
    const [fullOrder] = await attachItemsToOrders(createdRows);
    res.status(201).json(fullOrder);
  } catch (err) {
    await conn.rollback();
    next(err);
  } finally {
    conn.release();
  }
});

app.get("/api/orders/my", authRequired, async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT id, token_number, user_id, total_amount, status, est_prep_minutes, placed_at, updated_at
       FROM orders
       WHERE user_id = ?
       ORDER BY placed_at DESC, id DESC`,
      [req.user.id]
    );
    res.json(await attachItemsToOrders(rows));
  } catch (err) {
    next(err);
  }
});

app.get("/api/orders/:id", authRequired, async (req, res, next) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId < 1) {
      return res.status(400).json({ error: "Invalid order ID." });
    }

    const [rows] = await pool.execute(
      `SELECT id, token_number, user_id, total_amount, status, est_prep_minutes, placed_at, updated_at
       FROM orders WHERE id = ?`,
      [orderId]
    );
    if (!rows.length) return res.status(404).json({ error: "Order not found." });

    if (rows[0].user_id !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "Not authorized to view this order." });
    }

    const [fullOrder] = await attachItemsToOrders(rows);
    res.json(fullOrder);
  } catch (err) {
    next(err);
  }
});

app.patch("/api/orders/:id/cancel", authRequired, async (req, res, next) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId < 1) {
    return res.status(400).json({ error: "Invalid order ID." });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      "SELECT id, user_id, status FROM orders WHERE id = ? FOR UPDATE",
      [orderId]
    );
    if (!rows.length) {
      await conn.rollback();
      return res.status(404).json({ error: "Order not found." });
    }

    const order = rows[0];
    if (order.user_id !== req.user.id && req.user.role !== "admin") {
      await conn.rollback();
      return res.status(403).json({ error: "Not authorized to cancel this order." });
    }
    if (order.status !== "preparing") {
      await conn.rollback();
      return res.status(400).json({ error: `Cannot cancel an order that is ${order.status}.` });
    }

    await conn.execute("UPDATE orders SET status = 'cancelled' WHERE id = ?", [orderId]);
    await restoreOrderStock(conn, orderId);
    await conn.commit();

    const [updated] = await pool.execute("SELECT * FROM orders WHERE id = ?", [orderId]);
    const [fullOrder] = await attachItemsToOrders(updated);
    res.json(fullOrder);
  } catch (err) {
    await conn.rollback();
    next(err);
  } finally {
    conn.release();
  }
});

// ---------- Admin ----------

app.get("/api/admin/orders", authRequired, adminOnly, async (req, res, next) => {
  try {
    const { status } = req.query;
    let sql = `
      SELECT o.id, o.token_number, o.user_id, o.total_amount, o.status, o.est_prep_minutes,
             o.placed_at, o.updated_at, u.user_code, u.full_name, u.department
      FROM orders o
      JOIN users u ON u.id = o.user_id
    `;
    const params = [];

    if (status && status !== "all") {
      if (!VALID_ORDER_STATUSES.has(status)) {
        return res.status(400).json({ error: "Invalid status filter." });
      }
      sql += " WHERE o.status = ?";
      params.push(status);
    }

    sql += " ORDER BY o.placed_at DESC, o.id DESC";
    const [rows] = await pool.execute(sql, params);
    res.json(await attachItemsToOrders(rows));
  } catch (err) {
    next(err);
  }
});

app.patch("/api/admin/orders/:id/status", authRequired, adminOnly, async (req, res, next) => {
  const orderId = Number(req.params.id);
  const { status: nextStatus } = req.body || {};

  if (!Number.isInteger(orderId) || orderId < 1) {
    return res.status(400).json({ error: "Invalid order ID." });
  }
  if (!VALID_ORDER_STATUSES.has(nextStatus)) {
    return res.status(400).json({ error: "Invalid order status." });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      "SELECT id, token_number, status FROM orders WHERE id = ? FOR UPDATE",
      [orderId]
    );
    if (!rows.length) {
      await conn.rollback();
      return res.status(404).json({ error: "Order not found." });
    }

    const order = rows[0];
    if (order.status === nextStatus) {
      await conn.rollback();
      const [sameRows] = await pool.execute("SELECT * FROM orders WHERE id = ?", [orderId]);
      const [fullOrder] = await attachItemsToOrders(sameRows);
      return res.json(fullOrder);
    }
    if (!STATUS_TRANSITIONS[order.status].includes(nextStatus)) {
      await conn.rollback();
      return res.status(400).json({
        error: `Cannot move order from '${order.status}' to '${nextStatus}'.`,
      });
    }

    await conn.execute("UPDATE orders SET status = ? WHERE id = ?", [nextStatus, orderId]);

    if (nextStatus === "cancelled") {
      await restoreOrderStock(conn, orderId);
    }
    if (nextStatus === "ready") {
      await conn.execute(
        "UPDATE canteen_status SET current_token = GREATEST(current_token, ?) WHERE id = 1",
        [order.token_number]
      );
    }

    await conn.commit();

    const [updated] = await pool.execute("SELECT * FROM orders WHERE id = ?", [orderId]);
    const [fullOrder] = await attachItemsToOrders(updated);
    res.json(fullOrder);
  } catch (err) {
    await conn.rollback();
    next(err);
  } finally {
    conn.release();
  }
});

app.patch("/api/admin/canteen/status", authRequired, adminOnly, async (req, res, next) => {
  try {
    const { is_open, current_token } = req.body || {};
    const updates = [];
    const params = [];

    if (is_open !== undefined) {
      updates.push("is_open = ?");
      params.push(is_open ? 1 : 0);
    }
    if (current_token !== undefined) {
      const val = Number(current_token);
      if (!Number.isInteger(val) || val < 0) {
        return res.status(400).json({ error: "current_token must be a non-negative integer." });
      }
      updates.push("current_token = ?");
      params.push(val);
    }
    if (!updates.length) {
      return res.status(400).json({ error: "Provide is_open or current_token." });
    }

    await pool.execute(
      `UPDATE canteen_status SET ${updates.join(", ")} WHERE id = 1`,
      params
    );

    const [rows] = await pool.execute(
      "SELECT is_open, current_token, last_token_issued, updated_at FROM canteen_status WHERE id = 1"
    );
    res.json({
      is_open: Boolean(rows[0].is_open),
      current_token: Number(rows[0].current_token),
      last_token_issued: Number(rows[0].last_token_issued),
      updated_at: rows[0].updated_at,
    });
  } catch (err) {
    next(err);
  }
});

app.get("/api/admin/stats", authRequired, adminOnly, async (req, res, next) => {
  try {
    const [[summary]] = await pool.execute(`
      SELECT
        COUNT(*) AS total_orders_today,
        COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN total_amount ELSE 0 END), 0) AS revenue_today,
        COALESCE(SUM(status = 'preparing'), 0) AS preparing_count,
        COALESCE(SUM(status = 'ready'), 0) AS ready_count,
        COALESCE(SUM(status = 'completed'), 0) AS completed_count,
        COALESCE(SUM(status = 'cancelled'), 0) AS cancelled_count
      FROM orders
      WHERE DATE(placed_at) = CURDATE()
    `);
    const [[lowStock]] = await pool.execute(
      "SELECT COUNT(*) AS low_stock_count FROM menu_items WHERE stock <= 5 AND is_available = 1"
    );

    res.json({
      total_orders_today: Number(summary.total_orders_today),
      revenue_today: Number(summary.revenue_today),
      preparing_count: Number(summary.preparing_count),
      ready_count: Number(summary.ready_count),
      completed_count: Number(summary.completed_count),
      cancelled_count: Number(summary.cancelled_count),
      low_stock_count: Number(lowStock.low_stock_count),
    });
  } catch (err) {
    next(err);
  }
});

app.get("/api/admin/users", authRequired, adminOnly, async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT id, user_code, full_name, email, department, role, is_approved, created_at
       FROM users
       ORDER BY created_at DESC, id DESC`
    );
    res.json(rows.map(formatUser));
  } catch (err) {
    next(err);
  }
});

app.patch("/api/admin/users/:id/approve", authRequired, adminOnly, async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    const { is_approved = true } = req.body || {};
    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ error: "Invalid user ID." });
    }

    const [result] = await pool.execute(
      "UPDATE users SET is_approved = ? WHERE id = ?",
      [is_approved ? 1 : 0, userId]
    );
    if (!result.affectedRows) {
      return res.status(404).json({ error: "User not found." });
    }

    const [rows] = await pool.execute(
      `SELECT id, user_code, full_name, email, department, role, is_approved, created_at
       FROM users WHERE id = ?`,
      [userId]
    );
    res.json(formatUser(rows[0]));
  } catch (err) {
    next(err);
  }
});

// ---------- Error Handling ----------

app.use("/api", (req, res) => {
  res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
});

app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON body." });
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error." });
});

// ---------- Startup Seed ----------

async function seedDefaults() {
  await pool.execute(
    "INSERT IGNORE INTO canteen_status (id, is_open, current_token, last_token_issued) VALUES (1, 1, 0, 100)"
  );

  const demoAccounts = [
    {
      user_code: "STU101",
      full_name: "Demo Student",
      email: "student@college.edu",
      department: "CSE",
      role: "student",
      plainPassword: "student123",
    },
    {
      user_code: "ADMIN01",
      full_name: "Canteen Admin",
      email: "admin@college.edu",
      department: "Management",
      role: "admin",
      plainPassword: "admin123",
    },
  ];

  for (const acc of demoAccounts) {
    const [existing] = await pool.execute(
      "SELECT id FROM users WHERE user_code = ? LIMIT 1",
      [acc.user_code]
    );
    if (!existing.length) {
      const hash = await bcrypt.hash(acc.plainPassword, 10);
      await pool.execute(
        `INSERT INTO users (user_code, full_name, email, department, role, password_hash, is_approved)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [acc.user_code, acc.full_name, acc.email, acc.department, acc.role, hash]
      );
      console.log(`Seeded ${acc.role}: ${acc.user_code} / ${acc.plainPassword}`);
    }
  }
}

seedDefaults()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Smart Canteen running at http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to start server:", err.message);
    process.exit(1);
  });