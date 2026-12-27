pub mod entries;
pub mod sessions;
pub mod settings;

use rusqlite::Connection;
use std::path::Path;

/// Opens the SQLite database in WAL mode and runs each table module's schema
/// setup. Each table is written only by its own module.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(path)?;
    init(&conn)?;
    Ok(conn)
}

pub fn open_in_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    init(&conn)?;
    Ok(conn)
}

fn init(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )?;
    sessions::migrate(conn)?;
    entries::migrate(conn)?;
    settings::migrate(conn)?;
    Ok(())
}
