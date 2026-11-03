const db = require('./db/db');
const app = require('./app');

const PORT = Number(process.env.PORT) || 9999;

async function startServer() {
  try {
    const connection = await db.getConnection();
    connection.release();
    console.log(`เชื่อมต่อฐานข้อมูล ${process.env.DB_NAME || 'health_gate'} สำเร็จ`);
  } catch (error) {
    console.error('เชื่อมต่อฐานข้อมูลไม่สำเร็จ:', error.message);
  }
  app.listen(PORT, () => console.log(`Server is running on http://localhost:${PORT}`));
}

if (require.main === module) startServer();

module.exports = { app, startServer };
