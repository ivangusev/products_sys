import "dotenv/config";
import fs from "fs";
import path from "path";
import mysql from "mysql2/promise";
import { dbConfig } from "./pool.js";

const MIGRATIONS_DIR = path.join(process.cwd(), "db", "migrations");

async function migrate() {
  // Connect without selecting a database first so a fresh machine can bootstrap.
  const bootstrap = await mysql.createConnection({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
  });

  await bootstrap.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbConfig.database}\`
       CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await bootstrap.end();

  // multipleStatements lets a single .sql file contain several statements.
  const conn = await mysql.createConnection({ ...dbConfig, multipleStatements: true });

  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       VARCHAR(255) NOT NULL PRIMARY KEY,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [rows] = await conn.query<any[]>("SELECT name FROM schema_migrations");
    const applied = new Set(rows.map((r) => r.name));

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;

      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      console.log(`Applying ${file}...`);
      await conn.query(sql);
      await conn.query("INSERT INTO schema_migrations (name) VALUES (?)", [file]);
      count += 1;
    }

    if (count === 0) {
      console.log("No pending migrations. Database is up to date.");
    } else {
      console.log(`Applied ${count} migration(s) to ${dbConfig.database}.`);
    }
  } finally {
    await conn.end();
  }
}

migrate().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
