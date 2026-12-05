const express = require('express');
const path = require('path');
const crypto = require('node:crypto');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const db = require('./db/db');
const { hashPassword, verifyPassword, signSession, verifySession, signPatientCaseAccess, verifyPatientCaseAccess, SESSION_TTL_SECONDS } = require('./security');
const { isValidPatientPayload, isValidScreeningPayload, isValidRegistrationPayload, isValidPatientPortalCode, toFiniteNumber } = require('./validation');

const router = express.Router();
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const aiClient = process.env.GEMINI_API_KEY
  ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
  : null;
const sessionCookieName = 'kidq_session';
const loginAttempts = new Map();

function getCookie(req, name) {
  const cookies = req.headers.cookie || '';
  for (const part of cookies.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (key === name) {
      try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function sessionCookie(token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${sessionCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

async function loadCurrentUser(req) {
  const session = verifySession(getCookie(req, sessionCookieName), SESSION_SECRET);
  if (!session) return null;
  const [rows] = await db.query('SELECT user_id, username, role, is_active, patient_id FROM users WHERE user_id = ? LIMIT 1', [session.sub]);
  const account = rows[0];
  if (!account || !account.is_active) return null;
  return { sub: account.user_id, username: account.username, role: account.role, patientId: account.patient_id };
}

function rateLimitKey(req, username) {
  return `${req.ip || 'local'}:${String(username || '').trim().toLowerCase()}`;
}

function isLoginLimited(key) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const entry = loginAttempts.get(key);
  if (!entry || now - entry.startedAt >= windowMs) {
    loginAttempts.set(key, { startedAt: now, count: 1 });
    return false;
  }
  if (entry.count >= 5) return true;
  entry.count += 1;
  return false;
}

function requireAuth(req, res, next) {
  loadCurrentUser(req).then((user) => {
    if (!user) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' });
    req.user = user;
    next();
  }).catch((error) => {
      console.error('Session lookup failed:', error.message);
      return res.status(503).json({ error: 'ระบบบัญชีผู้ใช้ยังไม่พร้อมใช้งาน' });
  });
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'บัญชีนี้ไม่มีสิทธิ์ดำเนินการ' });
    }
    next();
  };
}

function canAccessPatientRecord(req, res, patientId) {
  if (['admin', 'clinician'].includes(req.user.role)) return true;
  if (req.user.role !== 'viewer') {
    res.status(403).json({ error: 'บัญชีนี้ไม่มีสิทธิ์ดำเนินการ' });
    return false;
  }

  const access = verifyPatientCaseAccess(req.body?.case_token, SESSION_SECRET);
  if (!access || access.sub !== Number(req.user.sub) || access.patientId !== Number(patientId)) {
    res.status(403).json({ error: 'บัญชีนี้เข้าถึงได้เฉพาะเคสที่ตนเองลงทะเบียน' });
    return false;
  }
  return true;
}

router.get('/api/auth/session', async (req, res) => {
  try {
    const user = await loadCurrentUser(req);
    if (!user) return res.json({ authenticated: false, user: null });
    res.json({ authenticated: true, user: { id: user.sub, username: user.username, role: user.role } });
  } catch (error) {
    console.error('Session lookup failed:', error.message);
    res.status(503).json({ error: 'ระบบบัญชีผู้ใช้ยังไม่พร้อมใช้งาน' });
  }
});

router.post('/api/auth/register', async (req, res) => {
  const { username, password } = req.body || {};
  const rawPatientCode = req.body?.patient_code;
  if (rawPatientCode != null && typeof rawPatientCode !== 'string') {
    return res.status(400).json({ error: 'รูปแบบรหัสลงทะเบียนคนไข้ไม่ถูกต้อง' });
  }
  const patientCode = typeof rawPatientCode === 'string' ? rawPatientCode.trim() : '';
  const key = 'register:' + (req.ip || 'local');
  if (isLoginLimited(key)) return res.status(429).json({ error: 'สมัครสมาชิกบ่อยเกินไป กรุณาลองใหม่ภายใน 15 นาที' });
  if (!isValidRegistrationPayload({ username, password })) {
    return res.status(400).json({ error: 'ชื่อผู้ใช้ต้องยาว 3–32 ตัวอักษร และรหัสผ่านต้องยาว 12–128 ตัวอักษร' });
  }
  if (patientCode && !isValidPatientPortalCode(patientCode)) {
    return res.status(400).json({ error: 'รูปแบบรหัสลงทะเบียนคนไข้ไม่ถูกต้อง' });
  }
  if (!SESSION_SECRET || Buffer.byteLength(SESSION_SECRET) < 32) {
    return res.status(503).json({ error: 'ระบบบัญชียังตั้งค่าไม่พร้อมใช้งาน' });
  }

  try {
    const passwordHash = await hashPassword(password);
    if (patientCode) return await registerPatientAccount(username.trim(), passwordHash, patientCode, res);
    await db.execute('INSERT INTO users (username, password_hash, role, is_active) VALUES (?, ?, ?, ?)',
      [username.trim(), passwordHash, 'viewer', false]);
    res.status(201).json({ message: 'สมัครสมาชิกสำเร็จ กรุณารอผู้ดูแลอนุมัติบัญชีก่อนเข้าสู่ระบบ', role: 'viewer', active: false });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'ชื่อผู้ใช้นี้ถูกใช้แล้ว' });
    console.error('Registration failed:', error.message);
    res.status(503).json({ error: 'สมัครสมาชิกไม่สำเร็จ กรุณาลองใหม่ภายหลัง' });
  }
});

async function registerPatientAccount(username, passwordHash, patientCode, res) {
  const codeHash = crypto.createHash('sha256').update(patientCode).digest('hex');
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [patients] = await connection.query(
      'SELECT Patient_id FROM patients WHERE portal_code_hash = ? AND portal_code_expires_at > UTC_TIMESTAMP() LIMIT 1 FOR UPDATE',
      [codeHash]
    );
    if (patients.length === 0) {
      await connection.rollback();
      return res.status(400).json({ error: 'รหัสลงทะเบียนไม่ถูกต้อง หมดอายุ หรือถูกใช้ไปแล้ว' });
    }

    const patientId = patients[0].Patient_id;
    await connection.execute('INSERT INTO users (username, password_hash, role, patient_id, is_active) VALUES (?, ?, ?, ?, TRUE)',
      [username, passwordHash, 'patient', patientId]);
    await connection.execute('UPDATE patients SET portal_code_hash = NULL, portal_code_expires_at = NULL WHERE Patient_id = ?', [patientId]);
    await connection.commit();
    res.status(201).json({ message: 'สร้างบัญชีคนไข้สำเร็จ เข้าสู่ระบบเพื่อดูผลของคุณ', role: 'patient', active: true });
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'ชื่อผู้ใช้ถูกใช้แล้ว หรือบัญชีคนไข้รายนี้ลงทะเบียนไปแล้ว' });
    }
    console.error('Patient account registration failed:', error.message);
    res.status(503).json({ error: 'สมัครสมาชิกไม่สำเร็จ กรุณาลองใหม่ภายหลัง' });
  } finally {
    connection.release();
  }
}

router.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  const key = rateLimitKey(req, username);
  if (isLoginLimited(key)) return res.status(429).json({ error: 'ลองเข้าสู่ระบบใหม่ภายใน 15 นาที' });
  if (typeof username !== 'string' || typeof password !== 'string' || !SESSION_SECRET || Buffer.byteLength(SESSION_SECRET) < 32) {
    return res.status(400).json({ error: 'กรุณาตรวจสอบชื่อผู้ใช้ รหัสผ่าน และการตั้งค่า session' });
  }

  try {
    const [rows] = await db.query('SELECT user_id, username, password_hash, role, is_active, patient_id FROM users WHERE username = ? LIMIT 1', [username.trim()]);
    const user = rows[0];
    const valid = user && user.is_active && await verifyPassword(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });

    loginAttempts.delete(key);
    const token = signSession(user, SESSION_SECRET);
    res.setHeader('Set-Cookie', sessionCookie(token, SESSION_TTL_SECONDS));
    res.json({ authenticated: true, user: { id: user.user_id, username: user.username, role: user.role } });
  } catch (error) {
    console.error('Login lookup failed:', error.message);
    res.status(503).json({ error: 'ระบบบัญชีผู้ใช้ยังไม่พร้อมใช้งาน' });
  }
});

router.post('/api/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  res.json({ message: 'ออกจากระบบแล้ว' });
});

router.get('/api/test', (_req, res) => {
  res.json({ message: 'Backend พร้อมทำงานแล้ว!' });
});

router.get('/api/admin/accounts', requireAuth, requireRole('admin'), async (_req, res) => {
  try {
    const [accounts] = await db.query(
      'SELECT user_id, username, role, patient_id, is_active, created_at FROM users ORDER BY username'
    );
    res.json(accounts);
  } catch (error) {
    console.error('Account list failed:', error.message);
    res.status(500).json({ error: 'โหลดรายการบัญชีไม่สำเร็จ' });
  }
});

router.get('/api/admin/patient-options', requireAuth, requireRole('admin'), async (_req, res) => {
  try {
    const [patients] = await db.query(
      `SELECT p.Patient_id AS patient_id, p.Patient_name AS name, u.user_id AS linked_user_id
       FROM patients p
       LEFT JOIN users u ON u.patient_id = p.Patient_id
       WHERE u.user_id IS NULL OR u.role = 'patient'
       ORDER BY p.Patient_name`,
      []
    );
    res.json(patients);
  } catch (error) {
    console.error('Patient account options failed:', error.message);
    res.status(500).json({ error: 'โหลดรายชื่อคนไข้ไม่สำเร็จ' });
  }
});

router.patch('/api/admin/accounts/:id/role', requireAuth, requireRole('admin'), async (req, res) => {
  const userId = Number(req.params.id);
  const { role } = req.body || {};
  const requestedPatientId = req.body?.patient_id;
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'รหัสบัญชีไม่ถูกต้อง' });
  if (!['admin', 'clinician', 'viewer', 'patient'].includes(role)) {
    return res.status(400).json({ error: 'role ไม่ถูกต้อง' });
  }
  const patientId = role === 'patient' ? Number(requestedPatientId) : null;
  if (role === 'patient' && (!Number.isInteger(patientId) || patientId <= 0)) {
    return res.status(400).json({ error: 'บัญชีคนไข้ต้องผูกกับระเบียนคนไข้' });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [accounts] = await connection.query(
      'SELECT user_id, role, is_active FROM users WHERE user_id = ? FOR UPDATE',
      [userId]
    );
    if (!accounts.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'ไม่พบบัญชีนี้' });
    }
    const account = accounts[0];

    if (account.role === 'admin' && account.is_active && role !== 'admin') {
      const [admins] = await connection.query('SELECT COUNT(*) AS total FROM users WHERE role = ? AND is_active = TRUE', ['admin']);
      if (Number(admins[0].total) <= 1) {
        await connection.rollback();
        return res.status(409).json({ error: 'ต้องเหลือบัญชี admin ที่ใช้งานได้อย่างน้อยหนึ่งบัญชี' });
      }
    }

    if (role === 'patient') {
      const [patients] = await connection.query('SELECT Patient_id FROM patients WHERE Patient_id = ? LIMIT 1', [patientId]);
      if (!patients.length) {
        await connection.rollback();
        return res.status(404).json({ error: 'ไม่พบระเบียนคนไข้ที่เลือก' });
      }
      const [linkedAccounts] = await connection.query(
        'SELECT user_id FROM users WHERE patient_id = ? AND user_id <> ? LIMIT 1 FOR UPDATE',
        [patientId, userId]
      );
      if (linkedAccounts.length) {
        await connection.rollback();
        return res.status(409).json({ error: 'ระเบียนคนไข้นี้ผูกกับบัญชีอื่นแล้ว' });
      }
    }

    await connection.execute('UPDATE users SET role = ?, patient_id = ?, is_active = TRUE WHERE user_id = ?', [role, patientId, userId]);
    await connection.commit();
    res.json({ message: 'เปลี่ยน role และอนุมัติบัญชีสำเร็จ' });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error('Account role update failed:', error.message);
    res.status(500).json({ error: 'เปลี่ยน role ไม่สำเร็จ' });
  } finally {
    connection.release();
  }
});

router.post('/api/admin/accounts/:id/reset-password', requireAuth, requireRole('admin'), async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'รหัสบัญชีไม่ถูกต้อง' });
  const temporaryPassword = crypto.randomBytes(24).toString('base64url');
  try {
    const passwordHash = await hashPassword(temporaryPassword);
    const [result] = await db.execute('UPDATE users SET password_hash = ? WHERE user_id = ?', [passwordHash, userId]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'ไม่พบบัญชีนี้' });
    res.json({ temporary_password: temporaryPassword });
  } catch (error) {
    console.error('Password reset failed:', error.message);
    res.status(500).json({ error: 'ตั้งรหัสผ่านใหม่ไม่สำเร็จ' });
  }
});

router.post('/api/add-patient', requireAuth, requireRole('admin', 'clinician', 'viewer'), async (req, res) => {
  const { name, age, weight, disease = '', fund } = req.body || {};
  if (!isValidPatientPayload({ name, age, weight, disease, fund })) {
    return res.status(400).json({ error: 'กรุณากรอกชื่อ อายุ น้ำหนัก และสิทธิการรักษาให้ถูกต้อง' });
  }

  const portalCode = crypto.randomBytes(32).toString('base64url');
  const portalCodeHash = crypto.createHash('sha256').update(portalCode).digest('hex');
  const sql = 'INSERT INTO patients (Patient_name, Patient_age, Patient_weight, underlying_disease, health_fund, portal_code_hash, portal_code_expires_at) VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 DAY))';
  try {
    const [result] = await db.execute(sql, [name.trim(), toFiniteNumber(age), toFiniteNumber(weight), disease.trim(), fund.trim(), portalCodeHash]);
    res.status(201).json({ message: 'ลงทะเบียนคนไข้สำเร็จ', patient_id: result.insertId, portal_code: portalCode, case_token: signPatientCaseAccess(req.user.sub, result.insertId, SESSION_SECRET) });
  } catch (error) {
    console.error('Error inserting patient:', error.message);
    res.status(500).json({ error: 'บันทึกข้อมูลคนไข้ไม่สำเร็จ' });
  }
});

router.post('/api/add-screening', requireAuth, requireRole('admin', 'clinician', 'viewer'), async (req, res) => {
  const { patient_id, blood_sugar, blood_pressure, qcard_risk } = req.body || {};
  if (!isValidScreeningPayload({ patient_id, blood_sugar, blood_pressure, qcard_risk })) {
    return res.status(400).json({ error: 'กรุณาตรวจสอบข้อมูลผลตรวจให้ถูกต้อง' });
  }

  if (!canAccessPatientRecord(req, res, toFiniteNumber(patient_id))) return;
  const sql = `INSERT INTO health_screening (patient_id, blood_sugar, blood_pressure, qcard_uacr_risk)
               VALUES (?, ?, ?, ?)`;
  try {
    await db.query(sql, [toFiniteNumber(patient_id), toFiniteNumber(blood_sugar), blood_pressure.trim(), String(toFiniteNumber(qcard_risk))]);
    res.status(201).json({ message: 'บันทึกผลตรวจสุขภาพสำเร็จ' });
  } catch (error) {
    console.error('Error inserting screening:', error.message);
    res.status(500).json({ error: 'บันทึกผลตรวจไม่สำเร็จ' });
  }
});

router.post('/api/analyze', requireAuth, requireRole('admin', 'clinician', 'viewer'), async (req, res) => {
  const { patient_id } = req.body || {};
  if (!Number.isInteger(toFiniteNumber(patient_id)) || toFiniteNumber(patient_id) <= 0) {
    return res.status(400).json({ error: 'รหัสคนไข้ไม่ถูกต้อง' });
  }
  if (!aiClient) return res.status(503).json({ error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY' });

  if (!canAccessPatientRecord(req, res, toFiniteNumber(patient_id))) return;
  let results;
  try {
    [results] = await db.query('SELECT * FROM health_screening WHERE patient_id = ? ORDER BY created_at DESC LIMIT 1', [toFiniteNumber(patient_id)]);
  } catch (error) {
    console.error('Error loading screening:', error.message);
    return res.status(500).json({ error: 'ค้นหาผลตรวจไม่สำเร็จ' });
  }
  if (results.length === 0) return res.status(404).json({ error: 'ไม่พบผลตรวจของคนไข้รายนี้' });

  const data = results[0];
  const prompt = `คุณเป็นผู้ช่วยให้ข้อมูลสุขภาพเบื้องต้น ไม่ใช่แพทย์ โปรดให้คำแนะนำภาษาไทย 3 ข้อ โดยระบุว่าควรปรึกษาบุคลากรทางการแพทย์และห้ามวินิจฉัยโรค จากข้อมูลนี้:\n- ระดับน้ำตาลในเลือด: ${data.blood_sugar} mg/dL\n- ความดันโลหิต: ${data.blood_pressure}\n- ค่า UACR: ${data.qcard_uacr_risk} mg/g`;
  try {
    const model = aiClient.getGenerativeModel({ model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite' });
    const result = await model.generateContent(prompt);
    const recommendation = result.response.text();
    try {
      await db.query('INSERT INTO ai_recommendations (patient_id, ai_module, ai_response_text) VALUES (?, ?, ?)',
        [toFiniteNumber(patient_id), 'Q-Card Risk Analysis', recommendation]);
    } catch (saveError) {
      console.error('Error saving AI recommendation:', saveError.message);
      return res.status(500).json({ error: 'บันทึกคำแนะนำไม่สำเร็จ' });
    }
    res.json({ message: 'วิเคราะห์สำเร็จ', ai_recommendation: recommendation });
  } catch (aiError) {
    console.error('AI analysis error:', aiError.message);
    res.status(502).json({ error: 'ระบบวิเคราะห์ AI ขัดข้อง กรุณาลองอีกครั้ง' });
  }
});

router.get('/api/patients-queue', requireAuth, requireRole('admin', 'clinician'), async (req, res) => {
  const sql = `
    SELECT p.Patient_id AS patient_id, p.Patient_name AS name, p.Patient_age AS age,
           s.blood_sugar, s.blood_pressure, s.qcard_uacr_risk AS uacr
    FROM patients p
    JOIN health_screening s ON p.Patient_id = s.patient_id
    ORDER BY s.qcard_uacr_risk DESC`;
  try {
    const [results] = await db.query(sql);
    res.json(results);
  } catch (error) {
    console.error('Error loading queue:', error.message);
    res.status(500).json({ error: 'โหลดคิวผู้ป่วยไม่สำเร็จ' });
  }
});

router.post('/api/patients/:id/portal-code', requireAuth, requireRole('admin', 'clinician'), async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'รหัสคนไข้ไม่ถูกต้อง' });
  const portalCode = crypto.randomBytes(32).toString('base64url');
  const portalCodeHash = crypto.createHash('sha256').update(portalCode).digest('hex');
  const sql = 'UPDATE patients p SET portal_code_hash = ?, portal_code_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 DAY) WHERE p.Patient_id = ? AND NOT EXISTS (SELECT 1 FROM users u WHERE u.patient_id = p.Patient_id)';
  try {
    const [result] = await db.execute(sql, [portalCodeHash, patientId]);
    if (result.affectedRows === 0) {
      const [rows] = await db.query('SELECT Patient_id FROM patients WHERE Patient_id = ? LIMIT 1', [patientId]);
      if (!rows.length) return res.status(404).json({ error: 'ไม่พบข้อมูลคนไข้' });
      return res.status(409).json({ error: 'คนไข้รายนี้มีบัญชีแล้ว' });
    }
    res.json({ portal_code: portalCode, expires_in_days: 30 });
  } catch (error) {
    console.error('Portal code generation failed:', error.message);
    res.status(500).json({ error: 'สร้างรหัสลงทะเบียนไม่สำเร็จ' });
  }
});

router.get('/api/patient/me', requireAuth, requireRole('patient'), async (req, res) => {
  if (!Number.isInteger(Number(req.user.patientId))) return res.status(403).json({ error: 'บัญชีนี้ยังไม่ได้ผูกกับข้อมูลคนไข้' });
  const patientId = Number(req.user.patientId);
  try {
    const [patients] = await db.query('SELECT Patient_name AS name, Patient_age AS age FROM patients WHERE Patient_id = ? LIMIT 1', [patientId]);
    if (!patients.length) return res.status(404).json({ error: 'ไม่พบข้อมูลคนไข้' });
    const [screenings] = await db.query('SELECT blood_sugar, blood_pressure, qcard_uacr_risk AS uacr, created_at FROM health_screening WHERE patient_id = ? ORDER BY Health_Screening_id DESC LIMIT 1', [patientId]);
    const [recommendations] = await db.query('SELECT ai_module, ai_response_text, created_at FROM ai_recommendations WHERE patient_id = ? ORDER BY Ai_id DESC LIMIT 20', [patientId]);
    res.json({ patient: patients[0], screening: screenings[0] || null, recommendations });
  } catch (error) {
    console.error('Patient portal lookup failed:', error.message);
    res.status(500).json({ error: 'โหลดข้อมูลคนไข้ไม่สำเร็จ' });
  }
});

router.delete('/api/patients/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'รหัสคนไข้ไม่ถูกต้อง' });

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('DELETE FROM ai_recommendations WHERE patient_id = ?', [patientId]);
    await connection.query('DELETE FROM health_screening WHERE patient_id = ?', [patientId]);
    const [result] = await connection.query('DELETE FROM patients WHERE Patient_id = ?', [patientId]);
    if (result.affectedRows === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'ไม่พบข้อมูลคนไข้' });
    }
    await connection.commit();
    res.json({ message: 'ลบข้อมูลสำเร็จ' });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error('Error deleting patient:', error.message);
    res.status(500).json({ error: 'ลบข้อมูลคนไข้ไม่สำเร็จ' });
  } finally {
    connection.release();
  }
});

const frontendFiles = new Set([
  'index.html',
  'dashboard.html',
  'kidney-twin.html',
  'login.html',
  'register.html',
  'patient.html',
  'developer.html',
  'app.js',
  'auth.js',
  'utils.js',
  'styles.css',
  'developer.js',
  'patient.js',
  'dashboard.js',
  'kidney-twin.js'
]);
router.get('/', (_req, res) => res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html')));
router.get('/:file', (req, res, next) => {
  if (!frontendFiles.has(req.params.file)) return next();
  res.sendFile(path.join(__dirname, '..', 'frontend', req.params.file));
});

module.exports = router;
