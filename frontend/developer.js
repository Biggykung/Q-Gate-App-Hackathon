(() => {
  const list = document.getElementById('accountList');
  const status = document.getElementById('accountStatus');
  const roleLabels = {
    admin: 'Admin',
    clinician: 'Clinician',
    viewer: 'Viewer',
    patient: 'Patient'
  };

  async function request(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'ดำเนินการไม่สำเร็จ');
    return data;
  }

  function createRoleSelect(account) {
    const select = document.createElement('select');
    select.className = 'form-field w-full rounded-lg border border-field px-3 py-2 text-sm text-slate-900';
    Object.entries(roleLabels).forEach(([role, label]) => {
      const option = document.createElement('option');
      option.value = role;
      option.textContent = label;
      option.selected = account.role === role;
      select.append(option);
    });
    return select;
  }

  function createPatientSelect(account, patients) {
    const select = document.createElement('select');
    select.className = 'form-field w-full rounded-lg border border-field px-3 py-2 text-sm text-slate-900 disabled:opacity-50';
    const prompt = document.createElement('option');
    prompt.value = '';
    prompt.textContent = 'เลือกระเบียนคนไข้';
    select.append(prompt);

    patients
      .filter((patient) => !patient.linked_user_id || Number(patient.linked_user_id) === Number(account.user_id))
      .forEach((patient) => {
        const option = document.createElement('option');
        option.value = patient.patient_id;
        option.textContent = `#${patient.patient_id} · ${patient.name}`;
        option.selected = Number(account.patient_id) === Number(patient.patient_id);
        select.append(option);
      });

    select.disabled = account.role !== 'patient';
    return select;
  }

  function appendTemporaryPassword(container, password) {
    const wrapper = document.createElement('div');
    wrapper.className = 'mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3';
    const label = document.createElement('p');
    label.className = 'text-xs font-semibold text-amber-950';
    label.textContent = 'รหัสชั่วคราว — แสดงครั้งนี้เท่านั้น';
    const row = document.createElement('div');
    row.className = 'mt-2 flex flex-wrap items-center gap-2';
    const value = document.createElement('code');
    value.className = 'break-all rounded bg-white px-2 py-1 font-mono text-sm text-slate-900';
    value.textContent = password;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'rounded-md bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800';
    copy.textContent = 'คัดลอก';
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(password);
      copy.textContent = 'คัดลอกแล้ว';
    });
    row.append(value, copy);
    wrapper.append(label, row);
    container.replaceChildren(wrapper);
  }

  function createAccountCard(account, patients) {
    const card = document.createElement('article');
    card.className = 'surface-soft border border-soft rounded-2xl p-5 shadow-sm';

    const heading = document.createElement('div');
    heading.className = 'flex flex-wrap items-center justify-between gap-2';
    const username = document.createElement('h2');
    username.className = 'text-lg font-bold text-slate-900';
    username.textContent = account.username;
    const accountState = document.createElement('span');
    accountState.className = account.is_active
      ? 'rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-900'
      : 'rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900';
    accountState.textContent = account.is_active ? 'ใช้งานได้' : 'รออนุมัติ';
    heading.append(username, accountState);

    const patientInfo = document.createElement('p');
    patientInfo.className = 'mt-1 text-xs text-slate-600';
    patientInfo.textContent = account.patient_id ? `ผูกกับระเบียนคนไข้ #${account.patient_id}` : 'ยังไม่ผูกกับระเบียนคนไข้';

    const controls = document.createElement('div');
    controls.className = 'mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto]';
    const roleSelect = createRoleSelect(account);
    const patientSelect = createPatientSelect(account, patients);
    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50';
    saveButton.textContent = 'บันทึก role';
    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.className = 'rounded-lg bg-gradient-to-r from-cyan-700 to-blue-700 px-4 py-2 text-sm font-semibold text-white hover:from-cyan-600 hover:to-blue-600 disabled:opacity-50';
    resetButton.textContent = 'ตั้งรหัสใหม่';
    const message = document.createElement('p');
    message.className = 'mt-2 text-sm text-slate-700';
    message.setAttribute('role', 'status');

    roleSelect.addEventListener('change', () => {
      patientSelect.disabled = roleSelect.value !== 'patient';
    });
    saveButton.addEventListener('click', async () => {
      if (roleSelect.value === 'patient' && !patientSelect.value) {
        message.textContent = 'กรุณาเลือกระเบียนคนไข้ก่อน';
        return;
      }
      saveButton.disabled = true;
      message.textContent = 'กำลังบันทึก...';
      try {
        await request(`/api/admin/accounts/${account.user_id}/role`, {
          method: 'PATCH',
          body: JSON.stringify({ role: roleSelect.value, patient_id: patientSelect.value || null })
        });
        await loadAccounts();
      } catch (error) {
        message.textContent = error.message;
        saveButton.disabled = false;
      }
    });
    resetButton.addEventListener('click', async () => {
      if (!window.confirm(`ตั้งรหัสผ่านใหม่ให้ ${account.username}? รหัสเดิมจะใช้ไม่ได้ทันที`)) return;
      resetButton.disabled = true;
      message.textContent = 'กำลังตั้งรหัสใหม่...';
      try {
        const data = await request(`/api/admin/accounts/${account.user_id}/reset-password`, { method: 'POST' });
        appendTemporaryPassword(message, data.temporary_password);
      } catch (error) {
        message.textContent = error.message;
      } finally {
        resetButton.disabled = false;
      }
    });

    controls.append(roleSelect, patientSelect, saveButton, resetButton);
    card.append(heading, patientInfo, controls, message);
    return card;
  }

  async function loadAccounts() {
    status.textContent = 'กำลังโหลดบัญชี...';
    list.replaceChildren();
    try {
      const [accounts, patients] = await Promise.all([
        request('/api/admin/accounts'),
        request('/api/admin/patient-options')
      ]);
      if (!accounts.length) {
        status.textContent = 'ยังไม่มีบัญชีผู้ใช้';
        return;
      }
      status.textContent = `มีบัญชีผู้ใช้ ${accounts.length} บัญชี`;
      accounts.forEach((account) => list.append(createAccountCard(account, patients)));
    } catch (error) {
      status.textContent = error.message;
    }
  }

  window.KIDQ_AUTH_READY?.then((user) => {
    if (user?.role === 'admin') loadAccounts();
  });
})();
