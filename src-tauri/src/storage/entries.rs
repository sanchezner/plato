use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// The sole writer of the `entries` table and its full-text index.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    User,
    Agent,
    System,
    Error,
}

impl EntryKind {
    pub fn as_str(self) -> &'static str {
        match self {
            EntryKind::User => "user",
            EntryKind::Agent => "agent",
            EntryKind::System => "system",
            EntryKind::Error => "error",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "user" => EntryKind::User,
            "agent" => EntryKind::Agent,
            "system" => EntryKind::System,
            _ => EntryKind::Error,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: i64,
    pub kind: EntryKind,
    pub content: String,
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub entry_id: i64,
    pub session_id: i64,
    pub session_title: String,
    pub kind: EntryKind,
    pub content: String,
    pub created_at: i64,
}

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            \"order\" INTEGER NOT NULL,
            kind TEXT NOT NULL,
            content TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'final',
            created_at INTEGER NOT NULL,
            UNIQUE(session_id, \"order\")
        );
        CREATE INDEX IF NOT EXISTS entries_session_order ON entries(session_id, \"order\");
        CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
            content,
            content='entries',
            content_rowid='id',
            tokenize='unicode61'
        );
        CREATE TRIGGER IF NOT EXISTS entries_ai AFTER INSERT ON entries BEGIN
            INSERT INTO entries_fts(rowid, content) VALUES (new.id, new.content);
        END;
        CREATE TRIGGER IF NOT EXISTS entries_ad AFTER DELETE ON entries BEGIN
            INSERT INTO entries_fts(entries_fts, rowid, content) VALUES ('delete', old.id, old.content);
        END;
        CREATE TRIGGER IF NOT EXISTS entries_au AFTER UPDATE OF content ON entries BEGIN
            INSERT INTO entries_fts(entries_fts, rowid, content) VALUES ('delete', old.id, old.content);
            INSERT INTO entries_fts(rowid, content) VALUES (new.id, new.content);
        END;",
    )
}

pub fn append(
    conn: &Connection,
    session_id: i64,
    kind: EntryKind,
    content: &str,
    status: &str,
    now: i64,
) -> rusqlite::Result<Entry> {
    let next_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(\"order\"), -1) + 1 FROM entries WHERE session_id = ?1",
        params![session_id],
        |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO entries (session_id, \"order\", kind, content, status, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            session_id,
            next_order,
            kind.as_str(),
            content,
            status,
            now
        ],
    )?;
    Ok(Entry {
        id: conn.last_insert_rowid(),
        kind,
        content: content.to_string(),
        status: status.to_string(),
    })
}

/// Loads the newest entries first, then reverses them into display order.
pub fn list_chronological(conn: &Connection, session_id: i64) -> rusqlite::Result<Vec<Entry>> {
    let mut stmt = conn.prepare(
        "SELECT id, kind, content, status
         FROM entries
         WHERE session_id = ?1
         ORDER BY \"order\" DESC, id DESC",
    )?;
    let rows = stmt.query_map(params![session_id], |row| {
        let kind: String = row.get(1)?;
        Ok(Entry {
            id: row.get(0)?,
            kind: EntryKind::parse(&kind),
            content: row.get(2)?,
            status: row.get(3)?,
        })
    })?;
    let mut entries: Vec<Entry> = rows.collect::<rusqlite::Result<_>>()?;
    entries.reverse();
    Ok(entries)
}

pub fn count(conn: &Connection, session_id: i64) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM entries WHERE session_id = ?1",
        params![session_id],
        |row| row.get(0),
    )
}

fn fts_query(text: &str) -> Option<String> {
    let terms: Vec<String> = text
        .split_whitespace()
        .filter(|term| term.chars().any(|ch| ch.is_alphanumeric()))
        .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

/// Full-text search across all sessions, newest hits first. Slash command
/// invocations are skipped so a `/search ...` line never matches itself.
pub fn search(conn: &Connection, text: &str) -> rusqlite::Result<Vec<SearchHit>> {
    let Some(query) = fts_query(text) else {
        return Ok(Vec::new());
    };
    let mut stmt = conn.prepare(
        "SELECT e.id, e.session_id, s.title, e.kind, e.content, e.created_at
         FROM entries_fts f
         JOIN entries e ON e.id = f.rowid
         JOIN sessions s ON s.id = e.session_id
         WHERE entries_fts MATCH ?1
           AND e.content NOT LIKE '/%'
         ORDER BY e.id DESC
         LIMIT 100",
    )?;
    let rows = stmt.query_map(params![query], |row| {
        let kind: String = row.get(3)?;
        Ok(SearchHit {
            entry_id: row.get(0)?,
            session_id: row.get(1)?,
            session_title: row.get(2)?,
            kind: EntryKind::parse(&kind),
            content: row.get(4)?,
            created_at: row.get(5)?,
        })
    })?;
    rows.collect()
}
