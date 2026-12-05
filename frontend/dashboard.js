const API_BASE = '/api';
const tbody = document.getElementById('queueTableBody');

function createCell(value, className = 'px-5 py-4') {
  const cell = document.createElement('td');
  cell.className = className;
  cell.textContent = value ?? '—';
  return cell;
}

function renderPatient(patient) {
  const row = document.createElement('tr');
  row.className = 'transition hover:bg-slate-50';
  row.append(createCell(`#${patient.patient_id}`, 'px-5 py-4 font-semibold text-slate-900'));

  const nameCell = document.createElement('td');
  nameCell.className = 'px-5 py-4';
  const name = document.createElement('span');
  name.className = 'font-medium text-slate-800';
  name.textContent = patient.name || 'ไม่ระบุชื่อ';
  const age = document.createElement('span');
  age.className = 'mt-1 block text-xs text-slate-500';
  age.textContent = `อายุ ${patient.age ?? '—'} ปี`;
  nameCell.append(name, age);
  row.append(nameCell);

  row.append(createCell(patient.blood_sugar), createCell(patient.blood_pressure), createCell(patient.uacr, 'px-5 py-4 font-semibold text-slate-700'));
  const riskCell = document.createElement('td');
  riskCell.className = 'px-5 py-4';
  riskCell.innerHTML = evaluateUACRRisk(patient.uacr).riskBadge;
  row.append(riskCell);

  const actionCell = document.createElement('td');
  actionCell.className = 'px-5 py-4';
  const actions = document.createElement('div');
  actions.className = 'mx-auto flex max-w-48 flex-col gap-2';
  const twinLink = document.createElement('a');
  const query = new URLSearchParams({ name: patient.name || '', age: patient.age ?? '', uacr: patient.uacr ?? '' });
  twinLink.href = `kidney-twin.html?${query.toString()}`;
  twinLink.className = 'rounded-lg bg-emerald-600 px-3 py-2 text-center text-sm font-medium text-white transition hover:bg-emerald-700';
  twinLink.textContent = 'เปิด Kidney Twin';
  const riskActions = document.createElement('div');
  riskActions.innerHTML = evaluateUACRRisk(patient.uacr).actionButton;
  const deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'rounded-lg px-3 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-50';
  deleteButton.textContent = 'ลบข้อมูล';
  deleteButton.addEventListener('click', () => deletePatient(patient.patient_id));
  const portalCodeButton = document.createElement('button');
  portalCodeButton.type = 'button';
  portalCodeButton.className = 'rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800 transition hover:bg-emerald-100';
  portalCodeButton.textContent = 'ออกรหัสให้คนไข้';
  portalCodeButton.addEventListener('click', () => issuePatientPortalCode(patient.patient_id));
  actions.append(twinLink, riskActions);
  if (['admin', 'clinician'].includes(window.KIDQ_USER?.role)) actions.append(portalCodeButton);
  if (window.KIDQ_USER?.role === 'admin') actions.append(deleteButton);
  actionCell.append(actions);
  row.append(actionCell);
  return row;
}

async function loadQueue() {
  tbody.replaceChildren();
  const loading = createCell('กำลังโหลดข้อมูล...', 'px-5 py-10 text-center text-slate-500');
  loading.colSpan = 7;
  loading.setAttribute('role', 'status');
  const loadingRow = document.createElement('tr');
  loadingRow.append(loading);
  tbody.append(loadingRow);

  try {
    const response = await fetch(`${API_BASE}/patients-queue`);
    if (!response.ok) throw new Error('โหลดรายการผู้ป่วยไม่สำเร็จ');
    const patients = await response.json();
    tbody.replaceChildren();
    if (!Array.isArray(patients) || patients.length === 0) {
      const empty = createCell('ยังไม่มีข้อมูลผู้ป่วยในระบบ', 'px-5 py-10 text-center text-slate-500');
      empty.colSpan = 7;
      const row = document.createElement('tr');
      row.append(empty);
      tbody.append(row);
      return;
    }
    patients.forEach((patient) => tbody.append(renderPatient(patient)));
  } catch (error) {
    const message = createCell(error.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้', 'px-5 py-10 text-center text-rose-700');
    message.colSpan = 7;
    const row = document.createElement('tr');
    row.append(message);
    tbody.replaceChildren(row);
  }
}

async function issuePatientPortalCode(id) {
  try {
    const response = await fetch(`${API_BASE}/patients/${encodeURIComponent(id)}/portal-code`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'สร้างรหัสไม่สำเร็จ');
    window.prompt('ส่งรหัสนี้ให้คนไข้เป็นการส่วนตัว (ใช้ได้ 30 วัน)', data.portal_code);
  } catch (error) {
    alert(error.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
  }
}

async function deletePatient(id) {
  if (!confirm(`ต้องการลบข้อมูลคนไข้รหัส #${id} ใช่หรือไม่?`)) return;
  try {
    const response = await fetch(`${API_BASE}/patients/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'ลบข้อมูลไม่สำเร็จ');
    await loadQueue();
  } catch (error) {
    alert(error.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
  }
}

window.KIDQ_AUTH_READY.then((user) => {
  if (user) loadQueue();
});