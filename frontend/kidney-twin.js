const sodiumSlider = document.getElementById('sodium-slider');
const sugarSlider = document.getElementById('sugar-slider');
const exerciseSlider = document.getElementById('exercise-slider');

const valSodium = document.getElementById('sodium-val');
const valSugar = document.getElementById('sugar-val');
const valExercise = document.getElementById('exercise-val');

const displayKidneyAge = document.getElementById('kidney-age-display');
const displayRisk = document.getElementById('score-display');

const statusBox = document.getElementById('status-box');
const statusText = document.getElementById('status-text');
const coachMessage = document.getElementById('coach-message');

let pAge = 45;
let BASE_KIDNEY_AGE = pAge + 13;
let BASE_RISK = 42;

function initPatientData(name, age, uacrValue) {
  const validAge = Number.isInteger(Number(age)) && Number(age) > 0 ? Number(age) : 45;
  const uacr = uacrValue === null || uacrValue === undefined || uacrValue === '' ? Number.NaN : Number(uacrValue);
  const hasUacr = Number.isFinite(uacr) && uacr >= 0;

  pAge = validAge;
  BASE_KIDNEY_AGE = pAge + 13;
  BASE_RISK = hasUacr ? (uacr < 30 ? 15 : uacr <= 300 ? 42 : 72) : 42;

  document.getElementById('patient-name').innerText = name || 'ไม่ระบุชื่อ';
  document.getElementById('patient-age').innerText = pAge;
  updateSimulation();
}

function updateSimulation() {
  let sodiumReduction = parseInt(sodiumSlider.value);
  let sugarReduction = parseInt(sugarSlider.value);
  let exerciseDays = parseInt(exerciseSlider.value);
  valSodium.innerText = sodiumReduction + '%';
  valSugar.innerText = sugarReduction + '%';
  valExercise.innerText = exerciseDays + ' วัน/สัปดาห์';

  let reducedRisk = (sodiumReduction / 10) * 4.0 + (sugarReduction / 10) * 3.5 + exerciseDays * 2.5;
  let newRisk = BASE_RISK - reducedRisk;
  if (newRisk < 5) newRisk = 5.2;

  let improvedAge = (sodiumReduction / 10) * 1.5 + (sugarReduction / 10) * 1.0 + exerciseDays * 0.8;
  let newKidneyAge = BASE_KIDNEY_AGE - improvedAge;
  if (newKidneyAge < pAge - 2) newKidneyAge = pAge - 2.5;

  displayKidneyAge.innerHTML = `${newKidneyAge.toFixed(1)} <span class="text-lg text-slate-500 font-normal">ปี</span>`;
  displayRisk.innerHTML = `${newRisk.toFixed(1)}<span class="text-lg text-slate-500 font-normal"> คะแนน</span>`;

  if (newRisk <= 20) {
    displayKidneyAge.className = 'text-4xl font-bold text-emerald-700';
    displayRisk.className = 'text-4xl font-bold text-emerald-700';

    statusBox.className = 'bg-emerald-50 border border-emerald-200 p-4 rounded-xl transition-all duration-500';
    statusBox.querySelector('p').innerText = 'คะแนนจำลอง: ต่ำ';
    statusBox.querySelector('p').className = 'font-semibold text-emerald-700';
    statusText.innerText = 'คะแนนจำลองลดลงตามค่าที่เลือก ตัวเลขนี้ไม่ใช่ผลคาดการณ์สุขภาพจริง';

    coachMessage.innerText = '"ทำได้ดีมากครับ รักษาพฤติกรรมสุขภาพที่เหมาะสมและปรึกษาบุคลากรทางการแพทย์ตามนัด"';
  } else if (newRisk <= 35) {
    displayKidneyAge.className = 'text-4xl font-bold text-amber-700';
    displayRisk.className = 'text-4xl font-bold text-amber-700';

    statusBox.className = 'bg-amber-50 border border-amber-200 p-4 rounded-xl transition-all duration-500';
    statusBox.querySelector('p').innerText = 'คะแนนจำลอง: ปานกลาง';
    statusBox.querySelector('p').className = 'font-semibold text-amber-700';
    statusText.innerText = 'ค่าคะแนนเปลี่ยนตามตัวเลือก แบบจำลองนี้ไม่ใช่การประเมินความเสี่ยงทางการแพทย์';

    coachMessage.innerText = '"ลองปรับพฤติกรรมทีละน้อย และปรึกษาบุคลากรทางการแพทย์เพื่อวางแผนที่เหมาะกับคุณ"';
  } else {
    displayKidneyAge.className = 'text-4xl font-bold text-rose-700';
    displayRisk.className = 'text-4xl font-bold text-rose-700';

    statusBox.className = 'bg-rose-50 border border-rose-200 p-4 rounded-xl transition-all duration-500';
    statusBox.querySelector('p').innerText = 'คะแนนจำลอง: สูง';
    statusBox.querySelector('p').className = 'font-semibold text-rose-700';
    statusText.innerText = 'สถานะนี้เป็นเพียงตัวอย่างจากแบบจำลอง ไม่สามารถใช้แทนผลตรวจหรือความเห็นแพทย์ได้';

    coachMessage.innerText = '"ข้อมูลนี้เป็นเพียงตัวอย่างเพื่อการเรียนรู้ โปรดปรึกษาบุคลากรทางการแพทย์เกี่ยวกับผลตรวจจริง"';
  }
}

sodiumSlider.addEventListener('input', updateSimulation);
sugarSlider.addEventListener('input', updateSimulation);
exerciseSlider.addEventListener('input', updateSimulation);

// ตรวจสอบสิทธิ์ก่อนโหลดข้อมูล
window.KIDQ_AUTH_READY.then(async (user) => {
  if (!user) return;

  if (user.role === 'patient') {

    const backBtn = document.querySelector('a[href="dashboard.html"]');
    if (backBtn) backBtn.href = 'patient.html';
    
    if (window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    try {
      const response = await fetch('/api/patient/me', { credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'โหลดข้อมูลไม่สำเร็จ');

      initPatientData(
        data.patient?.name || 'คนไข้',
        data.patient?.age,
        data.screening?.uacr
      );
    } catch (error) {
      document.getElementById('patient-name').innerText = 'ไม่สามารถโหลดข้อมูลได้';
    }
  } else {
    const urlParams = new URLSearchParams(window.location.search);
    initPatientData(
      urlParams.get('name') || 'นาย สมมติ รักษาดี',
      urlParams.get('age'),
      urlParams.get('uacr')
    );
  }
});