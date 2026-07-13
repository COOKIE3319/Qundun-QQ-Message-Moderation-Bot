import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_PROMPT } from './prompt.js';

const SETTING_DEFAULTS = {
  model_base_url: 'http://127.0.0.1:1234/v1',
  model_name: 'google/gemma-4-12b-qat',
  model_api_key: 'lm-studio',
  napcat_ws_url: '',
  napcat_token: '',
  context_size: '12',
  model_timeout_ms: '20000',
  max_images: '3',
  max_image_bytes: String(8 * 1024 * 1024),
  auto_recall: '1',
  prompt: DEFAULT_PROMPT
};

export class Store {
  constructor(databasePath, initial = {}) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS groups (
        group_id TEXT PRIMARY KEY,
        group_name TEXT NOT NULL DEFAULT '',
        member_count INTEGER,
        max_member_count INTEGER,
        monitored INTEGER NOT NULL DEFAULT 0,
        auto_recall INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        nickname TEXT NOT NULL DEFAULT '',
        message_text TEXT NOT NULL DEFAULT '',
        segments_json TEXT NOT NULL DEFAULT '[]',
        media_json TEXT NOT NULL DEFAULT '[]',
        received_at TEXT NOT NULL,
        audit_status TEXT NOT NULL DEFAULT 'pending',
        category TEXT NOT NULL DEFAULT '',
        confidence REAL,
        latency_ms INTEGER,
        model_raw TEXT NOT NULL DEFAULT '',
        recall_ok INTEGER,
        recall_error TEXT NOT NULL DEFAULT '',
        notify_ok INTEGER,
        notify_error TEXT NOT NULL DEFAULT '',
        UNIQUE(group_id, message_id)
      );

      CREATE INDEX IF NOT EXISTS idx_messages_group_id ON messages(group_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(audit_status, id DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_received ON messages(received_at DESC);

      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        kind TEXT NOT NULL,
        message TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(id DESC);
    `);
    ensureColumn(this.db, 'messages', 'notify_ok', 'INTEGER');
    ensureColumn(this.db, 'messages', 'notify_error', "TEXT NOT NULL DEFAULT ''");

    const seed = { ...SETTING_DEFAULTS, ...initial };
    const insert = this.db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)');
    this.db.exec('BEGIN');
    try {
      for (const [key, value] of Object.entries(seed)) insert.run(key, String(value ?? ''));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getSettings({ includeSecrets = false } = {}) {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const result = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    if (!includeSecrets) {
      result.napcat_token_configured = Boolean(result.napcat_token);
      result.model_api_key_configured = Boolean(result.model_api_key);
      delete result.napcat_token;
      delete result.model_api_key;
    }
    return result;
  }

  updateSettings(values) {
    const allowed = new Set(Object.keys(SETTING_DEFAULTS));
    const statement = this.db.prepare(`
      INSERT INTO settings(key, value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    this.db.exec('BEGIN');
    try {
      for (const [key, value] of Object.entries(values)) {
        if (!allowed.has(key) || value === undefined || value === null) continue;
        if ((key === 'napcat_token' || key === 'model_api_key') && value === '') continue;
        statement.run(key, String(value));
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  upsertDiscoveredGroups(groups) {
    const statement = this.db.prepare(`
      INSERT INTO groups(group_id, group_name, member_count, max_member_count)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(group_id) DO UPDATE SET
        group_name = excluded.group_name,
        member_count = excluded.member_count,
        max_member_count = excluded.max_member_count,
        updated_at = datetime('now')
    `);
    this.db.exec('BEGIN');
    try {
      for (const group of groups) {
        statement.run(
          String(group.group_id),
          String(group.group_name || ''),
          Number(group.member_count) || null,
          Number(group.max_member_count) || null
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listGroups() {
    return this.db.prepare(`
      SELECT group_id, group_name, member_count, max_member_count, monitored, auto_recall, updated_at
      FROM groups ORDER BY monitored DESC, group_name COLLATE NOCASE, group_id
    `).all().map(coerceBooleans);
  }

  setGroup(groupId, values) {
    this.db.prepare(`
      INSERT INTO groups(group_id, group_name, monitored, auto_recall, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(group_id) DO UPDATE SET
        group_name = CASE WHEN excluded.group_name = '' THEN groups.group_name ELSE excluded.group_name END,
        monitored = excluded.monitored,
        auto_recall = excluded.auto_recall,
        updated_at = datetime('now')
    `).run(
      String(groupId),
      String(values.group_name || ''),
      values.monitored ? 1 : 0,
      values.auto_recall === false ? 0 : 1
    );
  }

  isMonitored(groupId) {
    const row = this.db.prepare('SELECT monitored, auto_recall FROM groups WHERE group_id = ?').get(String(groupId));
    return row ? { monitored: Boolean(row.monitored), autoRecall: Boolean(row.auto_recall) } : { monitored: false, autoRecall: true };
  }

  insertMessage(message) {
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO messages(
        message_id, group_id, user_id, nickname, message_text, segments_json, received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(message.messageId),
      String(message.groupId),
      String(message.userId),
      String(message.nickname || ''),
      String(message.text || ''),
      JSON.stringify(message.segments || []),
      message.receivedAt
    );
    return result.changes ? Number(result.lastInsertRowid) : null;
  }

  updateMedia(id, media) {
    this.db.prepare('UPDATE messages SET media_json = ? WHERE id = ?').run(JSON.stringify(media), id);
  }

  getContext(groupId, beforeId, limit) {
    return this.db.prepare(`
      SELECT id, user_id, nickname, message_text, media_json, received_at, audit_status, category
      FROM messages
      WHERE group_id = ? AND id < ? AND audit_status IN ('allowed', 'recalled', 'flagged', 'recall_failed')
      ORDER BY id DESC LIMIT ?
    `).all(String(groupId), beforeId, limit).reverse().map(parseMessageRow);
  }

  finishAudit(id, decision) {
    this.db.prepare(`
      UPDATE messages SET audit_status = ?, category = ?, confidence = ?, latency_ms = ?,
        model_raw = ?, recall_ok = ?, recall_error = ?, notify_ok = ?, notify_error = ?
      WHERE id = ?
    `).run(
      decision.status,
      decision.category || '',
      decision.confidence ?? null,
      decision.latencyMs ?? null,
      decision.modelRaw || '',
      decision.recallOk === undefined ? null : decision.recallOk ? 1 : 0,
      decision.recallError || '',
      decision.notifyOk === undefined ? null : decision.notifyOk ? 1 : 0,
      decision.notifyError || '',
      id
    );
  }

  getMessage(id) {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(id));
    return row ? parseMessageRow(row) : null;
  }

  listMessages(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.groupId) { clauses.push('group_id = ?'); params.push(String(filters.groupId)); }
    if (filters.status) { clauses.push('audit_status = ?'); params.push(String(filters.status)); }
    if (filters.query) {
      clauses.push('(message_text LIKE ? OR nickname LIKE ? OR user_id LIKE ?)');
      const query = `%${String(filters.query).slice(0, 100)}%`;
      params.push(query, query, query);
    }
    const limit = Math.max(1, Math.min(200, Number(filters.limit) || 50));
    const offset = Math.max(0, Number(filters.offset) || 0);
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM messages ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    const total = this.db.prepare(`SELECT COUNT(*) AS count FROM messages ${where}`).get(...params).count;
    return { items: rows.map(parseMessageRow), total, limit, offset };
  }

  listRecalls(limit = 100) {
    return this.db.prepare(`
      SELECT * FROM messages WHERE audit_status = 'recalled' ORDER BY id DESC LIMIT ?
    `).all(Math.max(1, Math.min(500, Number(limit) || 100))).map(parseMessageRow);
  }

  stats() {
    const totals = this.db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(audit_status = 'allowed') AS allowed,
        SUM(audit_status = 'recalled') AS recalled,
        SUM(audit_status = 'error') AS errors,
        SUM(audit_status = 'pending') AS pending,
        ROUND(AVG(CASE WHEN latency_ms IS NOT NULL THEN latency_ms END)) AS avg_latency_ms
      FROM messages
    `).get();
    const today = this.db.prepare(`
      SELECT COUNT(*) AS total, SUM(audit_status = 'recalled') AS recalled
      FROM messages WHERE received_at >= datetime('now', 'localtime', 'start of day', 'utc')
    `).get();
    const monitored = this.db.prepare('SELECT COUNT(*) AS count FROM groups WHERE monitored = 1').get().count;
    const categories = this.db.prepare(`
      SELECT category, COUNT(*) AS count FROM messages
      WHERE audit_status = 'recalled' GROUP BY category ORDER BY count DESC
    `).all();
    return { ...totals, today, monitored_groups: monitored, categories };
  }

  addLog(level, kind, message, details = {}) {
    const result = this.db.prepare(`
      INSERT INTO logs(level, kind, message, details_json) VALUES (?, ?, ?, ?)
    `).run(level, kind, message, JSON.stringify(details));
    this.db.prepare('DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT 5000)').run();
    return {
      id: Number(result.lastInsertRowid), level, kind, message, details,
      created_at: new Date().toISOString()
    };
  }

  listLogs(limit = 100) {
    return this.db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT ?')
      .all(Math.max(1, Math.min(500, Number(limit) || 100)))
      .map((row) => ({ ...row, details: safeJson(row.details_json, {}) }));
  }

  close() {
    this.db.close();
  }
}

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function parseMessageRow(row) {
  return {
    ...row,
    segments: safeJson(row.segments_json, []),
    media: safeJson(row.media_json, []),
    recall_ok: row.recall_ok === null || row.recall_ok === undefined ? null : Boolean(row.recall_ok),
    notify_ok: row.notify_ok === null || row.notify_ok === undefined ? null : Boolean(row.notify_ok)
  };
}

function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function coerceBooleans(row) {
  return { ...row, monitored: Boolean(row.monitored), auto_recall: Boolean(row.auto_recall) };
}
