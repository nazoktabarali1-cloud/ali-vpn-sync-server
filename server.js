const express = require('express');
const { Pool } = require('pg');

const app = express();
app.use(express.json({ limit: '5mb' }));

const PORT = process.env.PORT || 3000;
const API_KEY = (process.env.API_KEY || '').trim();
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('ERROR: DATABASE_URL environment variable is not set.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000
});

// ساخت خودکار جدول در دیتابیس Neon در اولین اجرا
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cloud_sync_store (
      app_name   TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      data_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (app_name, user_id)
    );
  `);
  console.log('Database table ready.');
}

// بررسی اختیاری API Key (اگر در Render تعریف شده باشد)
function checkAuth(req, res, next) {
  if (!API_KEY) return next();
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (token !== API_KEY) {
    return res.status(401).json({ ok: false, error: 'Unauthorized: invalid API key' });
  }
  next();
}

// مسیر بررسی سلامت سرور
app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, status: 'healthy', db: 'connected' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// دریافت داده‌ها (Pull)
app.get('/api/v1/:app', checkAuth, async (req, res) => {
  const appName = String(req.params.app || 'vpn').trim().toLowerCase();
  const userId = String(req.query.userId || req.headers['x-user-id'] || 'ali').trim();

  try {
    const result = await pool.query(
      'SELECT data_json, updated_at FROM cloud_sync_store WHERE app_name = $1 AND user_id = $2',
      [appName, userId]
    );
    if (result.rows.length === 0) {
      return res.json({ ok: true, app: appName, userId, updatedAt: 0, data: [], [appName]: [] });
    }
    const row = result.rows[0];
    const items = Array.isArray(row.data_json) ? row.data_json : [];
    return res.json({
      ok: true,
      app: appName,
      userId,
      updatedAt: Number(row.updated_at || 0),
      data: items,
      [appName]: items
    });
  } catch (err) {
    console.error('GET error:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// آپلود و ذخیره داده‌ها (Push)
app.post('/api/v1/:app', checkAuth, async (req, res) => {
  const appName = String(req.params.app || 'vpn').trim().toLowerCase();
  const userId = String(
    req.query.userId || req.body?.userId || req.headers['x-user-id'] || 'ali'
  ).trim();
  const items = Array.isArray(req.body?.data) ? req.body.data : [];
  const updatedAt = Number(req.body?.updatedAt || Date.now());

  try {
    await pool.query(
      `INSERT INTO cloud_sync_store (app_name, user_id, data_json, updated_at)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (app_name, user_id)
       DO UPDATE SET data_json = EXCLUDED.data_json, updated_at = EXCLUDED.updated_at;`,
      [appName, userId, JSON.stringify(items), updatedAt]
    );
    return res.json({
      ok: true,
      app: appName,
      userId,
      count: items.length,
      updatedAt
    });
  } catch (err) {
    console.error('POST error:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`Ali VPN Sync Server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });
