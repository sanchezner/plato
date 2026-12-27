use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// The sole writer of the `sessions` table.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: i64,
    pub title: String,
    pub goal: String,
    pub phase: String,
    pub created_at: i64,
    pub updated_at: i64,
}

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            goal TEXT NOT NULL DEFAULT '',
            phase TEXT NOT NULL DEFAULT 'idle',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );",
    )
}

fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionSummary> {
    Ok(SessionSummary {
        id: row.get(0)?,
        title: row.get(1)?,
        goal: row.get(2)?,
        phase: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

pub fn create(conn: &Connection, title: &str, now: i64) -> rusqlite::Result<i64> {
    conn.execute(
        "INSERT INTO sessions (title, goal, phase, created_at, updated_at)
         VALUES (?1, '', 'idle', ?2, ?2)",
        params![title, now],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<SessionSummary>> {
    let mut stmt = conn.prepare(
        "SELECT id, title, goal, phase, created_at, updated_at
         FROM sessions
         ORDER BY updated_at DESC, id DESC",
    )?;
    let rows = stmt.query_map([], row_to_summary)?;
    rows.collect()
}

pub fn get(conn: &Connection, id: i64) -> rusqlite::Result<Option<SessionSummary>> {
    let mut stmt = conn.prepare(
        "SELECT id, title, goal, phase, created_at, updated_at
         FROM sessions WHERE id = ?1",
    )?;
    let mut rows = stmt.query_map(params![id], row_to_summary)?;
    match rows.next() {
        Some(row) => Ok(Some(row?)),
        None => Ok(None),
    }
}

pub fn title(conn: &Connection, id: i64) -> rusqlite::Result<Option<String>> {
    let mut stmt = conn.prepare("SELECT title FROM sessions WHERE id = ?1")?;
    let mut rows = stmt.query_map(params![id], |row| row.get(0))?;
    match rows.next() {
        Some(row) => Ok(Some(row?)),
        None => Ok(None),
    }
}

pub fn touch(conn: &Connection, id: i64, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sessions SET updated_at = ?2 WHERE id = ?1",
        params![id, now],
    )?;
    Ok(())
}
