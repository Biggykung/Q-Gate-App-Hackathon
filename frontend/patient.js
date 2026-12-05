const screeningDetails = document.getElementById('screeningDetails');
const recommendations = document.getElementById('recommendations');

function detailCard(label, value) {
  const card = document.createElement('div');
  card.className = 'rounded-xl border border-soft bg-white/70 p-4';
  const title = document.createElement('p');
  title.className = 'text-xs text-slate-500';
  title.textContent = label;
  const result = document.createElement('p');
  result.className = 'mt-1 font-semibold text-slate-900';
  result.textContent = value ?? '—';
  card.append(title, result);
  return card;
}

function displayDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('th-TH');
}

async function loadPatientPortal() {
  try {
    const response = await fetch('/api/patient/me', { credentials: 'same-origin' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'โหลดข้อมูลไม่สำเร็จ');

    document.getElementById('patientName').textContent = data.patient.name || 'คนไข้';
    document.getElementById('patientAge').textContent = 'อายุ ' + (data.patient.age ?? '—') + ' ปี';
    screeningDetails.replaceChildren();
    if (data.screening) {
      screeningDetails.append(
        detailCard('น้ำตาลในเลือด', data.screening.blood_sugar == null ? '—' : data.screening.blood_sugar + ' mg/dL'),
        detailCard('ความดันโลหิต', data.screening.blood_pressure || '—'),
        detailCard('UACR', data.screening.uacr == null ? '—' : data.screening.uacr + ' mg/g')
      );
      document.getElementById('screeningDate').textContent = 'บันทึกเมื่อ ' + displayDate(data.screening.created_at);
    } else {
      screeningDetails.textContent = 'ยังไม่มีผลตรวจในระบบ';
    }

    recommendations.replaceChildren();
    if (!Array.isArray(data.recommendations) || data.recommendations.length === 0) {
      recommendations.textContent = 'ยังไม่มีคำแนะนำจาก AI';
      return;
    }
    data.recommendations.forEach((item) => {
      const article = document.createElement('article');
      article.className = 'rounded-xl border border-soft bg-white/70 p-4';
      const date = document.createElement('p');
      date.className = 'mb-2 text-xs text-slate-500';
      date.textContent = displayDate(item.created_at);
      const text = document.createElement('p');
      text.className = 'whitespace-pre-line text-sm leading-6 text-slate-700';
      text.textContent = item.ai_response_text;
      article.append(date, text);
      recommendations.append(article);
    });
  } catch (error) {
    document.getElementById('patientName').textContent = 'ไม่สามารถโหลดข้อมูลได้';
    document.getElementById('patientAge').textContent = error.message || 'กรุณาลองใหม่ภายหลัง';
    screeningDetails.replaceChildren();
    recommendations.replaceChildren();
  }
}

window.KIDQ_AUTH_READY.then((user) => {
  if (user?.role === 'patient') loadPatientPortal();
});