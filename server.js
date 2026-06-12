const http = require('http');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DATA_FILE = path.join(DATA_DIR, 'bookings.json');
const MAX_VALUE = 9999;

let mutationQueue = Promise.resolve();
let storageReadyPromise = null;
let databasePool = null;

function queueMutation(task) {
  const run = mutationQueue.then(task, task);
  mutationQueue = run.then(() => undefined, () => undefined);
  return run;
}

function usesDatabase() {
  return Boolean(String(process.env.DATABASE_URL || '').trim());
}

function getDatabasePool() {
  if (!usesDatabase()) return null;
  if (databasePool) return databasePool;

  let Pool;
  try {
    ({ Pool } = require('pg'));
  } catch (error) {
    const missing = new Error('DATABASE_URL is set, but the `pg` package is not installed.');
    missing.cause = error;
    throw missing;
  }

  const sslSetting = String(process.env.DATABASE_SSL || '').trim().toLowerCase();
  const poolConfig = { connectionString: process.env.DATABASE_URL };
  if (['true', '1', 'require', 'required'].includes(sslSetting)) {
    poolConfig.ssl = { rejectUnauthorized: false };
  } else if (['false', '0', 'disable', 'disabled'].includes(sslSetting)) {
    poolConfig.ssl = false;
  }

  databasePool = new Pool(poolConfig);
  return databasePool;
}

async function ensureDatabaseSchema() {
  const pool = getDatabasePool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      student_id TEXT NOT NULL,
      cohort INTEGER NOT NULL,
      number INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT reservations_student_id_key UNIQUE (student_id),
      CONSTRAINT reservations_cohort_number_key UNIQUE (cohort, number)
    )
  `);
}

async function ensureStorageReady() {
  if (!storageReadyPromise) {
    storageReadyPromise = (async () => {
      if (usesDatabase()) {
        await ensureDatabaseSchema();
      } else {
        await ensureDataFile();
      }
    })().catch((error) => {
      storageReadyPromise = null;
      throw error;
    });
  }

  return storageReadyPromise;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, statusCode, message) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(message);
}

function sendExcel(res, xml) {
  const body = Buffer.from(`\ufeff${xml}`, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
    'Content-Disposition': 'attachment; filename="shirt-reservations.xls"',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function normalizeText(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

function normalizeStudentId(value) {
  return String(value ?? '').trim().replace(/\s+/g, '').toUpperCase();
}

function parseIntegerInRange(value, min = 1, max = MAX_VALUE) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    return null;
  }
  return number;
}

function sortBookings(a, b) {
  if (a.cohort !== b.cohort) return a.cohort - b.cohort;
  if (a.number !== b.number) return a.number - b.number;
  return String(a.createdAt).localeCompare(String(b.createdAt));
}

function summarizeBookings(bookings) {
  const byCohort = {};
  for (const booking of bookings) {
    byCohort[booking.cohort] = (byCohort[booking.cohort] || 0) + 1;
  }

  return {
    total: bookings.length,
    byCohort
  };
}

function normalizeStoredBooking(entry) {
  if (!entry || typeof entry !== 'object') return null;

  const cohort = parseIntegerInRange(entry.cohort ?? entry.year);
  const number = parseIntegerInRange(entry.number);
  const name = normalizeText(entry.name);
  const studentId = normalizeStudentId(entry.studentId ?? entry.student_id);
  const createdAtValue = entry.createdAt ?? entry.created_at;
  const createdAt = createdAtValue instanceof Date
    ? createdAtValue.toISOString()
    : typeof createdAtValue === 'string'
      ? createdAtValue
      : new Date().toISOString();

  if (!cohort || !number || !name || !studentId) {
    return null;
  }

  return {
    id: typeof entry.id === 'string' && entry.id ? entry.id : crypto.randomUUID(),
    name,
    studentId,
    cohort,
    number,
    createdAt
  };
}

async function ensureDataFile() {
  await fs.mkdir(DATA_DIR, { recursive: true });

  try {
    await fs.access(DATA_FILE);
  } catch {
    await fs.writeFile(DATA_FILE, '[]\n', 'utf8');
  }
}

async function loadBookingsFromFile() {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeStoredBooking)
      .filter(Boolean)
      .sort(sortBookings);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return [];
    }
    return [];
  }
}

async function saveBookingsFromFile(bookings) {
  await fs.writeFile(DATA_FILE, JSON.stringify(bookings, null, 2) + '\n', 'utf8');
}

async function loadBookingsFromDatabase() {
  const pool = getDatabasePool();
  const result = await pool.query(`
    SELECT
      id,
      name,
      student_id AS "studentId",
      cohort,
      number,
      created_at AS "createdAt"
    FROM reservations
    ORDER BY cohort ASC, number ASC, created_at ASC
  `);

  return result.rows
    .map(normalizeStoredBooking)
    .filter(Boolean)
    .sort(sortBookings);
}

async function saveBookingsFromDatabase(bookings) {
  const pool = getDatabasePool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM reservations');

    for (const booking of bookings) {
      await client.query(
        `
          INSERT INTO reservations (id, name, student_id, cohort, number, created_at)
          VALUES ($1, $2, $3, $4, $5, $6)
        `,
        [
          booking.id,
          booking.name,
          booking.studentId,
          booking.cohort,
          booking.number,
          booking.createdAt
        ]
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function loadBookings() {
  await ensureStorageReady();
  return usesDatabase() ? loadBookingsFromDatabase() : loadBookingsFromFile();
}

async function saveBookings(bookings) {
  await ensureStorageReady();
  return usesDatabase() ? saveBookingsFromDatabase(bookings) : saveBookingsFromFile(bookings);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve('');
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', reject);
  });
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
      return 'application/javascript; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const targetPath = path.normalize(path.join(PUBLIC_DIR, safePath));
  const relative = path.relative(PUBLIC_DIR, targetPath);

  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(targetPath);
    if (!stat.isFile()) {
      throw new Error('Not a file');
    }

    const body = await fs.readFile(targetPath);
    res.writeHead(200, {
      'Content-Type': contentTypeFor(targetPath),
      'Content-Length': body.length,
      'Cache-Control': 'no-store'
    });
    res.end(body);
  } catch {
    try {
      const indexPath = path.join(PUBLIC_DIR, 'index.html');
      const body = await fs.readFile(indexPath);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store'
      });
      res.end(body);
    } catch {
      sendText(res, 404, 'Not found');
    }
  }
}

function adminPasswordFromRequest(req, url) {
  return req.headers['x-admin-password'] || url.searchParams.get('password') || '';
}

function isAdminRequest(req, url) {
  return String(adminPasswordFromRequest(req, url)) === ADMIN_PASSWORD;
}

function validateReservationPayload(payload) {
  const name = normalizeText(payload.name);
  const studentId = normalizeStudentId(payload.studentId);
  const cohort = parseIntegerInRange(payload.cohort ?? payload.year);
  const number = parseIntegerInRange(payload.number);

  if (!name) return { error: 'กรุณากรอกชื่อ-สกุล' };
  if (name.length > 120) return { error: 'ชื่อยาวเกินไป' };
  if (!studentId) return { error: 'กรุณากรอกรหัสนักศึกษา' };
  if (studentId.length > 30) return { error: 'รหัสนักศึกษายาวเกินไป' };
  if (!cohort) return { error: 'กรุณากรอกเลขรุ่น' };
  if (!number) return { error: 'กรุณากรอกเลขที่จอง' };

  return {
    name,
    studentId,
    cohort,
    number
  };
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeSheetName(value) {
  const cleaned = String(value || 'ข้อมูล')
    .replace(/[\[\]\*\?\/\\:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'ข้อมูล').slice(0, 31);
}

function excelCell(value, type = 'String') {
  return `<Cell><Data ss:Type="${type}">${escapeXml(value)}</Data></Cell>`;
}

function formatExportTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().replace('T', ' ').slice(0, 16);
}

function buildExcelXml(bookings) {
  const cohorts = Array.from(new Set(bookings.map((booking) => booking.cohort))).sort((a, b) => a - b);
  const sheetKeys = cohorts.length ? cohorts : ['ไม่มีข้อมูล'];
  const sheets = sheetKeys.map((cohort) => {
    const rows = cohorts.length
      ? bookings.filter((booking) => booking.cohort === cohort).sort(sortBookings)
      : [];

    const bodyRows = rows.length
      ? rows.map((booking) => `
        <Row>
          ${excelCell(booking.cohort, 'Number')}
          ${excelCell(booking.number, 'Number')}
          ${excelCell(booking.name)}
          ${excelCell(booking.studentId)}
          ${excelCell(formatExportTime(booking.createdAt))}
        </Row>
      `).join('')
      : `
        <Row>
          ${excelCell('ไม่มีข้อมูล')}
        </Row>
      `;

    return `
      <Worksheet ss:Name="${escapeXml(safeSheetName(cohorts.length ? `รุ่น ${cohort}` : 'ไม่มีข้อมูล'))}">
        <Table>
          <Column ss:Width="80" />
          <Column ss:Width="70" />
          <Column ss:Width="180" />
          <Column ss:Width="130" />
          <Column ss:Width="150" />
          <Row>
            ${excelCell('รุ่น')}
            ${excelCell('เลข')}
            ${excelCell('ชื่อ-สกุล')}
            ${excelCell('รหัสนักศึกษา')}
            ${excelCell('เวลาจอง')}
          </Row>
          ${bodyRows}
        </Table>
      </Worksheet>
    `;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:html="http://www.w3.org/TR/REC-html40">
  ${sheets}
</Workbook>`;
}

async function handleApiReservations(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/reservations') {
    const bookings = await loadBookings();
    sendJson(res, 200, {
      reservations: bookings,
      summary: summarizeBookings(bookings),
      maxValue: MAX_VALUE
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/reservations') {
    let payload;
    try {
      const body = await readBody(req);
      payload = body ? JSON.parse(body) : {};
    } catch (error) {
      sendJson(res, error && error.statusCode ? error.statusCode : 400, { error: 'JSON ไม่ถูกต้อง' });
      return;
    }

    const validated = validateReservationPayload(payload);
    if (validated.error) {
      sendJson(res, 400, { error: validated.error });
      return;
    }

    try {
      const result = await queueMutation(async () => {
        const bookings = await loadBookings();
        const duplicateNumber = bookings.find((booking) => booking.cohort === validated.cohort && booking.number === validated.number);
        if (duplicateNumber) {
          const conflict = new Error('เลขนี้ถูกใช้แล้วในรุ่นนี้');
          conflict.statusCode = 409;
          throw conflict;
        }

        const duplicateStudentId = bookings.find((booking) => normalizeStudentId(booking.studentId) === validated.studentId);
        if (duplicateStudentId) {
          const conflict = new Error('รหัสนักศึกษานี้มีการจองแล้ว');
          conflict.statusCode = 409;
          throw conflict;
        }

        const booking = {
          id: crypto.randomUUID(),
          ...validated,
          createdAt: new Date().toISOString()
        };

        const next = [...bookings, booking].sort(sortBookings);
        await saveBookings(next);

        return {
          booking,
          summary: summarizeBookings(next)
        };
      });

      sendJson(res, 201, result);
    } catch (error) {
      sendJson(res, error && error.statusCode ? error.statusCode : 500, {
        error: error && error.message ? error.message : 'บันทึกไม่สำเร็จ'
      });
    }
    return;
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/reservations/')) {
    if (!isAdminRequest(req, url)) {
      sendJson(res, 401, { error: 'รหัสผ่านหลังบ้านไม่ถูกต้อง' });
      return;
    }

    const id = decodeURIComponent(url.pathname.replace('/api/reservations/', ''));
    if (!id) {
      sendJson(res, 400, { error: 'ไม่พบรหัสรายการที่จะลบ' });
      return;
    }

    try {
      const result = await queueMutation(async () => {
        const bookings = await loadBookings();
        const next = bookings.filter((booking) => booking.id !== id);
        if (next.length === bookings.length) {
          const missing = new Error('ไม่พบรายการจอง');
          missing.statusCode = 404;
          throw missing;
        }

        await saveBookings(next);
        return {
          reservations: next,
          summary: summarizeBookings(next)
        };
      });

      sendJson(res, 200, result);
    } catch (error) {
      sendJson(res, error && error.statusCode ? error.statusCode : 500, {
        error: error && error.message ? error.message : 'ลบรายการไม่สำเร็จ'
      });
    }
    return;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
}

async function handleAdmin(req, res, url) {
  if (req.method === 'POST' && url.pathname === '/api/admin/login') {
    let payload = {};
    try {
      const body = await readBody(req);
      payload = body ? JSON.parse(body) : {};
    } catch {
      sendJson(res, 400, { error: 'JSON ไม่ถูกต้อง' });
      return;
    }

    if (String(payload.password || '') !== ADMIN_PASSWORD) {
      sendJson(res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
      return;
    }

    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/export') {
    if (!isAdminRequest(req, url)) {
      sendJson(res, 401, { error: 'รหัสผ่านหลังบ้านไม่ถูกต้อง' });
      return;
    }

    const bookings = await loadBookings();
    sendExcel(res, buildExcelXml(bookings));
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

async function requestHandler(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (url.pathname === '/healthz') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/api/reservations' || url.pathname.startsWith('/api/reservations/')) {
      await handleApiReservations(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/api/admin/')) {
      await handleAdmin(req, res, url);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    await serveStatic(req, res, url.pathname);
  } catch (error) {
    sendText(res, 500, error && error.message ? error.message : 'Internal Server Error');
  }
}

async function main() {
  await ensureStorageReady();
  const server = http.createServer((req, res) => {
    requestHandler(req, res);
  });

  server.listen(PORT, () => {
    console.log(`Shirt reservation app running on http://localhost:${PORT}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
