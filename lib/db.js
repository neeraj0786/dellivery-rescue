const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const db = new DatabaseSync(path.join(process.env.DATA_DIR || '.', 'rescue.db'));
db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, token TEXT UNIQUE, tenant TEXT, ndr_id TEXT, awb TEXT, brand TEXT, reason TEXT, city TEXT, language TEXT, state TEXT, pending TEXT,
  outcome TEXT, status TEXT, takeover INTEGER DEFAULT 0, reminders INTEGER DEFAULT 0, llm_inr REAL DEFAULT 0, created_at INTEGER, last_customer_at INTEGER, last_agent_at INTEGER, resolved_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS conv_ndr ON conversations (tenant, ndr_id);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, sender TEXT, text TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS timeline (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, awb TEXT, event TEXT, detail TEXT, at INTEGER);`);
module.exports = db;
