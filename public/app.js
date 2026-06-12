const MAX_VALUE = 9999;
const LOCAL_STORAGE_KEY = 'shirt-reservation-form:v2';
const LEGACY_STORAGE_KEY = 'shirt-reservation-form:v1';
const DEFAULT_ADMIN_PASSWORD = 'admin123';
const USE_LOCAL_STORAGE = location.protocol === 'file:' || new URLSearchParams(location.search).get('mode') === 'local';

let memoryBookings = [];

const state = {
  reservations: [],
  filterCohort: 'all',
  search: '',
  adminLoggedIn: false,
  adminPassword: ''
};

const reservationForm = document.getElementById('reservationForm');
const nameInput = document.getElementById('name');
const studentIdInput = document.getElementById('studentId');
const cohortInput = document.getElementById('cohort');
const numberInput = document.getElementById('number');
const submitButton = document.getElementById('submitButton');
const searchInput = document.getElementById('searchInput');
const filterCohort = document.getElementById('filterCohort');
const reservationRows = document.getElementById('reservationRows');
const metrics = document.getElementById('metrics');
const summaryMeta = document.getElementById('summaryMeta');
const status = document.getElementById('status');
const availabilityHint = document.getElementById('availabilityHint');
const reloadButton = document.getElementById('reloadButton');
const adminOpenButton = document.getElementById('adminOpenButton');
const adminCloseButton = document.getElementById('adminCloseButton');
const adminModal = document.getElementById('adminModal');
const adminLoginForm = document.getElementById('adminLoginForm');
const adminPasswordInput = document.getElementById('adminPassword');
const adminLoginStatus = document.getElementById('adminLoginStatus');
const adminPanel = document.getElementById('adminPanel');
const adminRows = document.getElementById('adminRows');
const adminStatus = document.getElementById('adminStatus');
const exportButton = document.getElementById('exportButton');
const adminRefreshButton = document.getElementById('adminRefreshButton');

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

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('th-TH', {
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(date);
}

function normalizeSearch(value) {
  return String(value ?? '').trim().toLowerCase();
}

function sortBookings(a, b) {
  if (a.cohort !== b.cohort) return a.cohort - b.cohort;
  if (a.number !== b.number) return a.number - b.number;
  return String(a.createdAt).localeCompare(String(b.createdAt));
}

function normalizeStoredBooking(entry) {
  if (!entry || typeof entry !== 'object') return null;

  const cohort = parseIntegerInRange(entry.cohort ?? entry.year);
  const number = parseIntegerInRange(entry.number);
  const name = normalizeText(entry.name);
  const studentId = normalizeStudentId(entry.studentId);
  const createdAt = typeof entry.createdAt === 'string' ? entry.createdAt : new Date().toISOString();

  if (!cohort || !number || !name || !studentId) {
    return null;
  }

  return {
    id: typeof entry.id === 'string' && entry.id ? entry.id : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name,
    studentId,
    cohort,
    number,
    createdAt
  };
}

function uniqueCohorts(bookings = state.reservations) {
  return Array.from(new Set(bookings.map((booking) => booking.cohort))).sort((a, b) => a - b);
}

function summarizeReservations(bookings) {
  const byCohort = {};
  for (const booking of bookings) {
    byCohort[booking.cohort] = (byCohort[booking.cohort] || 0) + 1;
  }

  return {
    total: bookings.length,
    byCohort
  };
}

function readLocalBookings() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeStoredBooking)
      .filter(Boolean)
      .sort(sortBookings);
  } catch {
    return memoryBookings
      .map(normalizeStoredBooking)
      .filter(Boolean)
      .sort(sortBookings);
  }
}

function saveLocalBookings(bookings) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(bookings));
  } catch {
    memoryBookings = [...bookings];
  }
}

function validatePayload(payload) {
  const name = normalizeText(payload.name);
  const studentId = normalizeStudentId(payload.studentId);
  const cohort = parseIntegerInRange(payload.cohort);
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

function createBookingRecord(bookings, payload) {
  const validated = validatePayload(payload);
  if (validated.error) {
    const error = new Error(validated.error);
    error.statusCode = 400;
    throw error;
  }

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

  return {
    id: globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: validated.name,
    studentId: validated.studentId,
    cohort: validated.cohort,
    number: validated.number,
    createdAt: new Date().toISOString()
  };
}

async function readReservations() {
  if (USE_LOCAL_STORAGE) {
    const reservations = readLocalBookings();
    return {
      reservations,
      summary: summarizeReservations(reservations)
    };
  }

  const response = await fetch('/api/reservations', {
    headers: {
      'Accept': 'application/json'
    }
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'โหลดข้อมูลไม่สำเร็จ');
  }

  const reservations = Array.isArray(data.reservations)
    ? data.reservations.map(normalizeStoredBooking).filter(Boolean)
    : [];

  return {
    reservations,
    summary: data.summary || summarizeReservations(reservations)
  };
}

async function createReservation(payload) {
  if (USE_LOCAL_STORAGE) {
    const bookings = readLocalBookings();
    const booking = createBookingRecord(bookings, payload);
    const next = [...bookings, booking].sort(sortBookings);
    saveLocalBookings(next);
    return {
      booking,
      summary: summarizeReservations(next)
    };
  }

  const response = await fetch('/api/reservations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'บันทึกไม่สำเร็จ');
  }

  return {
    ...data,
    booking: normalizeStoredBooking(data.booking)
  };
}

async function deleteReservation(id) {
  if (USE_LOCAL_STORAGE) {
    const next = readLocalBookings().filter((booking) => booking.id !== id);
    saveLocalBookings(next);
    return {
      reservations: next,
      summary: summarizeReservations(next)
    };
  }

  const response = await fetch(`/api/reservations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: {
      'Accept': 'application/json',
      'X-Admin-Password': state.adminPassword
    }
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'ลบรายการไม่สำเร็จ');
  }

  return data;
}

function bookingsForCohort(cohort) {
  return state.reservations.filter((booking) => String(booking.cohort) === String(cohort));
}

function isNumberTaken(cohort, number) {
  return state.reservations.some((booking) => booking.cohort === cohort && booking.number === number);
}

function currentDuplicateState() {
  const cohort = parseIntegerInRange(cohortInput.value);
  const number = parseIntegerInRange(numberInput.value);
  if (!cohort || !number) {
    return {
      cohort,
      number,
      duplicate: false
    };
  }

  return {
    cohort,
    number,
    duplicate: isNumberTaken(cohort, number)
  };
}

function updateSummary(summary = null) {
  const effectiveSummary = summary || summarizeReservations(state.reservations);
  const cohorts = uniqueCohorts();

  summaryMeta.innerHTML = `
    <div class="meta-pill">
      <span>รวมทั้งหมด</span>
      <strong>${effectiveSummary.total || 0}</strong>
    </div>
    ${cohorts.slice(0, 6).map((cohort) => `
      <div class="meta-pill">
        <span>รุ่น ${cohort}</span>
        <strong>${effectiveSummary.byCohort?.[cohort] || 0}</strong>
      </div>
    `).join('')}
  `;

  metrics.innerHTML = cohorts.length
    ? cohorts.map((cohort) => `
      <div class="metric">
        <span>รุ่น ${cohort}</span>
        <strong>${effectiveSummary.byCohort?.[cohort] || 0}</strong>
      </div>
    `).join('')
    : `
      <div class="metric">
        <span>ยังไม่มีข้อมูล</span>
        <strong>0</strong>
      </div>
    `;
}

function updateFilterOptions() {
  const currentValue = state.filterCohort;
  const options = ['<option value="all">ทุกรุ่น</option>'];

  for (const cohort of uniqueCohorts()) {
    options.push(`<option value="${cohort}">รุ่น ${cohort}</option>`);
  }

  filterCohort.innerHTML = options.join('');
  if ([...filterCohort.options].some((option) => option.value === currentValue)) {
    filterCohort.value = currentValue;
  } else {
    filterCohort.value = 'all';
    state.filterCohort = 'all';
  }
}

function updateAvailabilityHint() {
  const { cohort, number, duplicate } = currentDuplicateState();

  availabilityHint.dataset.tone = duplicate ? 'error' : '';
  submitButton.disabled = duplicate;

  if (!cohort && !number) {
    availabilityHint.textContent = 'กรอกรุ่นและเลข ระบบจะตรวจซ้ำให้ทันที';
    return;
  }

  if (!cohort) {
    availabilityHint.textContent = 'กรุณากรอกเลขรุ่นก่อน';
    return;
  }

  if (!number) {
    const count = bookingsForCohort(cohort).length;
    availabilityHint.textContent = count
      ? `รุ่น ${cohort} มีรายการจองแล้ว ${count} รายการ`
      : `รุ่น ${cohort} ยังไม่มีรายการจอง`;
    return;
  }

  if (duplicate) {
    availabilityHint.textContent = `เลข ${number} ถูกจองแล้วในรุ่น ${cohort} จึงกดบันทึกไม่ได้`;
    return;
  }

  availabilityHint.textContent = `เลข ${number} ยังว่างในรุ่น ${cohort}`;
}

function filteredReservations() {
  const search = normalizeSearch(state.search);
  return state.reservations.filter((booking) => {
    const matchesCohort = state.filterCohort === 'all' || String(booking.cohort) === String(state.filterCohort);
    const haystack = `${booking.name} ${booking.studentId} รุ่น ${booking.cohort} ${booking.number}`.toLowerCase();
    const matchesSearch = !search || haystack.includes(search);
    return matchesCohort && matchesSearch;
  });
}

function renderTable() {
  const rows = filteredReservations();

  if (!rows.length) {
    reservationRows.innerHTML = `
      <tr>
        <td colspan="5" class="empty-state">ยังไม่มีรายการที่ตรงกับตัวกรอง</td>
      </tr>
    `;
    return;
  }

  reservationRows.innerHTML = rows.map((booking) => `
    <tr>
      <td><span class="year-badge">รุ่น ${booking.cohort}</span></td>
      <td><span class="number-badge">${booking.number}</span></td>
      <td>${escapeHtml(booking.name)}</td>
      <td>${escapeHtml(booking.studentId)}</td>
      <td>${escapeHtml(formatTime(booking.createdAt))}</td>
    </tr>
  `).join('');
}

function renderAdminRows() {
  if (!state.adminLoggedIn) {
    adminRows.innerHTML = `
      <tr>
        <td colspan="6" class="empty-state">ล็อกอินเพื่อดูข้อมูล</td>
      </tr>
    `;
    return;
  }

  if (!state.reservations.length) {
    adminRows.innerHTML = `
      <tr>
        <td colspan="6" class="empty-state">ยังไม่มีรายการจอง</td>
      </tr>
    `;
    return;
  }

  adminRows.innerHTML = state.reservations.map((booking) => `
    <tr>
      <td><span class="year-badge">รุ่น ${booking.cohort}</span></td>
      <td><span class="number-badge">${booking.number}</span></td>
      <td>${escapeHtml(booking.name)}</td>
      <td>${escapeHtml(booking.studentId)}</td>
      <td>${escapeHtml(formatTime(booking.createdAt))}</td>
      <td>
        <button type="button" class="danger-btn" data-delete-id="${escapeHtml(booking.id)}">ลบ</button>
      </td>
    </tr>
  `).join('');
}

function renderAll(summary = null) {
  updateSummary(summary);
  updateFilterOptions();
  updateAvailabilityHint();
  renderTable();
  renderAdminRows();
}

function setStatus(element, message, tone = '') {
  element.textContent = message;
  element.dataset.tone = tone;
}

async function loadReservations() {
  const data = await readReservations();
  state.reservations = Array.isArray(data.reservations)
    ? data.reservations.map(normalizeStoredBooking).filter(Boolean).sort(sortBookings)
    : [];
  renderAll(data.summary || summarizeReservations(state.reservations));
}

async function loginAdmin(password) {
  const normalizedPassword = String(password ?? '');

  if (USE_LOCAL_STORAGE) {
    if (normalizedPassword !== DEFAULT_ADMIN_PASSWORD) {
      throw new Error('รหัสผ่านไม่ถูกต้อง');
    }
    state.adminPassword = normalizedPassword;
    state.adminLoggedIn = true;
    return;
  }

  const response = await fetch('/api/admin/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify({
      password: normalizedPassword
    })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'ล็อกอินไม่สำเร็จ');
  }

  state.adminPassword = normalizedPassword;
  state.adminLoggedIn = true;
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

function buildExcelXml(bookings) {
  const groups = uniqueCohorts(bookings);
  const sheetCohorts = groups.length ? groups : ['ไม่มีข้อมูล'];
  const sheets = sheetCohorts.map((cohort) => {
    const rows = groups.length
      ? bookings.filter((booking) => booking.cohort === cohort).sort(sortBookings)
      : [];

    const bodyRows = rows.length
      ? rows.map((booking) => `
        <Row>
          ${excelCell(booking.cohort, 'Number')}
          ${excelCell(booking.number, 'Number')}
          ${excelCell(booking.name)}
          ${excelCell(booking.studentId)}
          ${excelCell(formatTime(booking.createdAt))}
        </Row>
      `).join('')
      : `
        <Row>
          ${excelCell('ไม่มีข้อมูล')}
        </Row>
      `;

    return `
      <Worksheet ss:Name="${escapeXml(safeSheetName(groups.length ? `รุ่น ${cohort}` : 'ไม่มีข้อมูล'))}">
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

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function exportExcel() {
  if (USE_LOCAL_STORAGE) {
    const xml = buildExcelXml(state.reservations);
    const blob = new Blob([`\ufeff${xml}`], { type: 'application/vnd.ms-excel;charset=utf-8' });
    downloadBlob(blob, 'shirt-reservations.xls');
    return;
  }

  const response = await fetch('/api/admin/export', {
    headers: {
      'X-Admin-Password': state.adminPassword
    }
  });

  if (!response.ok) {
    let message = 'โหลด Excel ไม่สำเร็จ';
    try {
      const data = await response.json();
      message = data.error || message;
    } catch {
      // Keep the generic message when the response is not JSON.
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  downloadBlob(blob, 'shirt-reservations.xls');
}

reservationForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  const { duplicate } = currentDuplicateState();
  if (duplicate) {
    setStatus(status, 'เลขนี้ถูกใช้แล้วในรุ่นนี้ จึงบันทึกไม่ได้', 'error');
    updateAvailabilityHint();
    return;
  }

  setStatus(status, 'กำลังบันทึก...', '');

  const payload = {
    name: nameInput.value,
    studentId: studentIdInput.value,
    cohort: Number(cohortInput.value),
    number: Number(numberInput.value)
  };

  try {
    const data = await createReservation(payload);

    setStatus(status, `บันทึกสำเร็จ: รุ่น ${data.booking.cohort} เลข ${data.booking.number}`, 'success');
    reservationForm.reset();
    await loadReservations();
    cohortInput.value = String(data.booking.cohort);
    nameInput.focus();
  } catch (error) {
    setStatus(status, error.message || 'บันทึกไม่สำเร็จ', 'error');
  } finally {
    updateAvailabilityHint();
  }
});

[cohortInput, numberInput].forEach((input) => {
  input.addEventListener('input', updateAvailabilityHint);
});

studentIdInput.addEventListener('input', () => {
  studentIdInput.value = normalizeStudentId(studentIdInput.value);
});

searchInput.addEventListener('input', () => {
  state.search = searchInput.value;
  renderTable();
});

filterCohort.addEventListener('change', () => {
  state.filterCohort = filterCohort.value;
  renderTable();
});

reloadButton.addEventListener('click', async () => {
  setStatus(status, 'กำลังรีเฟรช...', '');
  try {
    await loadReservations();
    setStatus(status, 'รีเฟรชข้อมูลแล้ว', 'success');
  } catch (error) {
    setStatus(status, error.message || 'รีเฟรชไม่สำเร็จ', 'error');
  }
});

adminOpenButton.addEventListener('click', () => {
  adminModal.hidden = false;
  if (state.adminLoggedIn) {
    adminLoginForm.hidden = true;
    adminPanel.hidden = false;
    renderAdminRows();
  } else {
    adminLoginForm.hidden = false;
    adminPanel.hidden = true;
    adminPasswordInput.value = '';
    setStatus(adminLoginStatus, '', '');
    setTimeout(() => adminPasswordInput.focus(), 0);
  }
});

adminCloseButton.addEventListener('click', () => {
  adminModal.hidden = true;
});

adminModal.addEventListener('click', (event) => {
  if (event.target === adminModal) {
    adminModal.hidden = true;
  }
});

adminLoginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setStatus(adminLoginStatus, 'กำลังล็อกอิน...', '');

  try {
    await loginAdmin(adminPasswordInput.value);
    adminLoginForm.hidden = true;
    adminPanel.hidden = false;
    setStatus(adminStatus, 'เข้าสู่ระบบหลังบ้านแล้ว', 'success');
    await loadReservations();
  } catch (error) {
    setStatus(adminLoginStatus, error.message || 'ล็อกอินไม่สำเร็จ', 'error');
  }
});

adminRefreshButton.addEventListener('click', async () => {
  setStatus(adminStatus, 'กำลังรีเฟรช...', '');
  try {
    await loadReservations();
    setStatus(adminStatus, 'รีเฟรชข้อมูลแล้ว', 'success');
  } catch (error) {
    setStatus(adminStatus, error.message || 'รีเฟรชไม่สำเร็จ', 'error');
  }
});

exportButton.addEventListener('click', async () => {
  setStatus(adminStatus, 'กำลังสร้างไฟล์ Excel...', '');
  try {
    await exportExcel();
    setStatus(adminStatus, 'สร้างไฟล์ Excel แล้ว', 'success');
  } catch (error) {
    setStatus(adminStatus, error.message || 'โหลด Excel ไม่สำเร็จ', 'error');
  }
});

adminRows.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-delete-id]');
  if (!button) return;

  const id = button.getAttribute('data-delete-id');
  const booking = state.reservations.find((entry) => entry.id === id);
  if (!booking) return;

  const ok = window.confirm(`ลบรายการรุ่น ${booking.cohort} เลข ${booking.number} ของ ${booking.name} ใช่ไหม`);
  if (!ok) return;

  setStatus(adminStatus, 'กำลังลบรายการ...', '');
  try {
    const data = await deleteReservation(id);
    if (Array.isArray(data.reservations)) {
      state.reservations = data.reservations.map(normalizeStoredBooking).filter(Boolean).sort(sortBookings);
      renderAll(data.summary || summarizeReservations(state.reservations));
    } else {
      await loadReservations();
    }
    setStatus(adminStatus, 'ลบรายการแล้ว', 'success');
  } catch (error) {
    setStatus(adminStatus, error.message || 'ลบรายการไม่สำเร็จ', 'error');
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !adminModal.hidden) {
    adminModal.hidden = true;
  }
});

document.addEventListener('DOMContentLoaded', async () => {
  state.filterCohort = 'all';
  state.search = '';
  searchInput.value = '';
  try {
    await loadReservations();
    setStatus(status, USE_LOCAL_STORAGE ? 'พร้อมใช้งาน (local)' : 'พร้อมใช้งาน', 'success');
  } catch (error) {
    setStatus(status, error.message || 'โหลดข้อมูลไม่สำเร็จ', 'error');
    renderAll();
  }
});
