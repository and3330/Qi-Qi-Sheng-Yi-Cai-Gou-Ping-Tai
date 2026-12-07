import pg from "pg";

// 同意紀錄：會員註冊、訂單結帳時勾選同意條款的時間。可重複執行；新欄位皆可為空。
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const client = new pg.Client({ connectionString });
await client.connect();
try {
  await client.query(`
    ALTER TABLE IF EXISTS members ADD COLUMN IF NOT EXISTS terms_accepted_at timestamp;
    ALTER TABLE IF EXISTS orders ADD COLUMN IF NOT EXISTS terms_accepted_at timestamp;
  `);
  console.log("Terms consent migration complete");
} finally {
  await client.end();
}
