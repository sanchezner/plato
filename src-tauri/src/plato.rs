use crate::commands::{self, CommandInfo};
use crate::storage::entries::{self, Entry, EntryKind, SearchHit};
use crate::storage::sessions::{self, SessionSummary};
use crate::storage::settings;
use rusqlite::Connection;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct SnapshotCore {
    pub title: String,
    pub entries: Vec<Entry>,
    pub history: Vec<String>,
    pub session_id: i64,
    pub sessions: Vec<SessionSummary>,
    pub commands: Vec<CommandInfo>,
}

pub enum CoreEvent {
    EntryAdded(Entry),
    HistoryUpdated(Vec<String>),
    ViewCleared,
    SessionsUpdated(Vec<SessionSummary>),
    SessionSwitched {
        session_id: i64,
        title: String,
        entries: Vec<Entry>,
    },
}

pub struct Plato {
    conn: Connection,
    pub current_session_id: i64,
    pub history: Vec<String>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn db_err(error: rusqlite::Error) -> String {
    error.to_string()
}

impl Plato {
    pub fn new(conn: Connection) -> Result<Self, String> {
        let history = settings::get(&conn, "history")
            .map_err(db_err)?
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .unwrap_or_default();

        let existing = sessions::list(&conn).map_err(db_err)?;
        let stored = settings::get(&conn, "current_session")
            .map_err(db_err)?
            .and_then(|raw| raw.parse::<i64>().ok())
            .filter(|id| existing.iter().any(|session| session.id == *id));
        let current_session_id = match stored.or_else(|| existing.first().map(|s| s.id)) {
            Some(id) => id,
            None => {
                let id = sessions::create(&conn, "new session", now_ms()).map_err(db_err)?;
                settings::set(&conn, "current_session", &id.to_string()).map_err(db_err)?;
                id
            }
        };
        if stored.is_none() {
            settings::set(&conn, "current_session", &current_session_id.to_string())
                .map_err(db_err)?;
        }

        Ok(Self {
            conn,
            current_session_id,
            history,
        })
    }

    pub fn snapshot(&self) -> Result<SnapshotCore, String> {
        let title = sessions::title(&self.conn, self.current_session_id)
            .map_err(db_err)?
            .unwrap_or_else(|| "new session".to_string());
        let entries = entries::list_chronological(&self.conn, self.current_session_id)
            .map_err(db_err)?;
        let sessions = sessions::list(&self.conn).map_err(db_err)?;
        Ok(SnapshotCore {
            title,
            entries,
            history: self.history.clone(),
            session_id: self.current_session_id,
            sessions,
            commands: commands::info(),
        })
    }

    pub fn submit(&mut self, text: String) -> Result<Vec<CoreEvent>, String> {
        let mut events = Vec::new();
        let now = now_ms();

        // Save the user message before doing anything with it.
        let user_entry = entries::append(
            &self.conn,
            self.current_session_id,
            EntryKind::User,
            &text,
            "final",
            now,
        )
        .map_err(db_err)?;
        sessions::touch(&self.conn, self.current_session_id, now).map_err(db_err)?;
        events.push(CoreEvent::EntryAdded(user_entry));

        if self.history.last().map(|last| last != &text).unwrap_or(true) {
            self.history.push(text.clone());
        }
        let history_json = serde_json::to_string(&self.history).map_err(|e| e.to_string())?;
        settings::set(&self.conn, "history", &history_json).map_err(db_err)?;
        events.push(CoreEvent::HistoryUpdated(self.history.clone()));

        if let Some((name, args)) = commands::parse(&text) {
            match commands::find(name) {
                Some(spec) => {
                    (spec.handler)(self, args, &mut events)?;
                }
                None => {
                    self.append_entry(
                        EntryKind::Error,
                        &format!("unknown command: {name} (try /help)"),
                        &mut events,
                    )?;
                }
            }
        }
        Ok(events)
    }

    pub fn append_entry(
        &mut self,
        kind: EntryKind,
        content: &str,
        events: &mut Vec<CoreEvent>,
    ) -> Result<Entry, String> {
        let now = now_ms();
        let entry = entries::append(
            &self.conn,
            self.current_session_id,
            kind,
            content,
            "final",
            now,
        )
        .map_err(db_err)?;
        sessions::touch(&self.conn, self.current_session_id, now).map_err(db_err)?;
        events.push(CoreEvent::EntryAdded(entry.clone()));
        Ok(entry)
    }

    pub fn clear_view(&self, events: &mut Vec<CoreEvent>) {
        events.push(CoreEvent::ViewCleared);
    }

    pub fn sessions(&self) -> Result<Vec<SessionSummary>, String> {
        sessions::list(&self.conn).map_err(db_err)
    }

    pub fn create_session(
        &mut self,
        title: &str,
        events: &mut Vec<CoreEvent>,
    ) -> Result<(), String> {
        let trimmed = title.trim();
        let title = if trimmed.is_empty() {
            "new session".to_string()
        } else {
            trimmed.to_string()
        };
        let now = now_ms();
        let id = sessions::create(&self.conn, &title, now).map_err(db_err)?;
        settings::set(&self.conn, "current_session", &id.to_string()).map_err(db_err)?;
        self.current_session_id = id;
        events.push(CoreEvent::SessionsUpdated(self.sessions()?));
        events.push(CoreEvent::SessionSwitched {
            session_id: id,
            title,
            entries: Vec::new(),
        });
        Ok(())
    }

    pub fn resolve_session(&self, query: &str) -> Result<Option<i64>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(None);
        }
        let list = self.sessions()?;
        if let Ok(id) = query.parse::<i64>() {
            if let Some(session) = list.iter().find(|s| s.id == id) {
                return Ok(Some(session.id));
            }
        }
        let lower = query.to_lowercase();
        if let Some(session) = list
            .iter()
            .find(|s| s.title.to_lowercase() == lower)
        {
            return Ok(Some(session.id));
        }
        let matches: Vec<&SessionSummary> = list
            .iter()
            .filter(|s| s.title.to_lowercase().starts_with(&lower))
            .collect();
        if matches.len() == 1 {
            return Ok(Some(matches[0].id));
        }
        Ok(None)
    }

    pub fn switch_to_session(
        &mut self,
        id: i64,
        events: &mut Vec<CoreEvent>,
    ) -> Result<(), String> {
        let Some(session) = sessions::get(&self.conn, id).map_err(db_err)? else {
            return Err(format!("no session: {id}"));
        };
        let now = now_ms();
        sessions::touch(&self.conn, id, now).map_err(db_err)?;
        settings::set(&self.conn, "current_session", &id.to_string()).map_err(db_err)?;
        self.current_session_id = id;
        let entries = entries::list_chronological(&self.conn, id).map_err(db_err)?;
        events.push(CoreEvent::SessionsUpdated(self.sessions()?));
        events.push(CoreEvent::SessionSwitched {
            session_id: id,
            title: session.title,
            entries,
        });
        Ok(())
    }

    pub fn search(&self, query: &str) -> Result<Vec<SearchHit>, String> {
        entries::search(&self.conn, query).map_err(db_err)
    }

    pub fn seed_fake_entries(&mut self, count: usize) -> Result<(), String> {
        if entries::count(&self.conn, self.current_session_id).map_err(db_err)? > 0 {
            return Ok(());
        }
        let now = now_ms();
        for i in 0..count {
            let kind = match i % 4 {
                0 => EntryKind::User,
                1 => EntryKind::Agent,
                2 => EntryKind::System,
                _ => EntryKind::Error,
            };
            let content = if i % 37 == 5 {
                format!("line {i} one\nline {i} two\nline {i} three")
            } else if i % 53 == 9 {
                format!(
                    "long wrapped line {i} {}",
                    "the quick brown fox jumps over the lazy dog ".repeat(4)
                )
            } else {
                match kind {
                    EntryKind::User => format!("user line {i}"),
                    EntryKind::Agent => format!("agent reply {i} · something short"),
                    EntryKind::System => format!("system note {i}"),
                    EntryKind::Error => format!("error line {i}"),
                }
            };
            entries::append(
                &self.conn,
                self.current_session_id,
                kind,
                &content,
                "final",
                now,
            )
            .map_err(db_err)?;
        }
        Ok(())
    }
}

/// The screen receives only serialized command descriptions; the registry and
/// handlers live in Rust.
#[allow(dead_code)]
fn _registry_is_public_type(_: &CommandInfo) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::REGISTRY;
    use crate::storage;
    use std::path::PathBuf;

    fn temp_db_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "plato-test-{}-{}-{}.db",
            std::process::id(),
            name,
            nanos
        ))
    }

    fn cleanup(path: &std::path::Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    fn open(path: &std::path::Path) -> Plato {
        let conn = storage::open(path).expect("open db");
        Plato::new(conn).expect("init plato")
    }

    #[test]
    fn writes_wal_mode_and_persists_sessions_entries_and_history() {
        let path = temp_db_path("persist");
        {
            let conn = storage::open(&path).expect("open db");
            let mode: String = conn
                .query_row("PRAGMA journal_mode", [], |row| row.get(0))
                .unwrap();
            assert_eq!(mode.to_lowercase(), "wal");

            let mut plato = Plato::new(conn).unwrap();
            let snapshot = plato.snapshot().unwrap();
            assert_eq!(snapshot.title, "new session");
            assert!(snapshot.entries.is_empty());

            let events = plato.submit("photosynthesis turns light into sugar".into()).unwrap();
            assert!(matches!(events[0], CoreEvent::EntryAdded(ref entry) if entry.kind == EntryKind::User));
            assert!(matches!(events[1], CoreEvent::HistoryUpdated(_)));

            plato.submit("/new cellular respiration".into()).unwrap();
            let switched = plato.snapshot().unwrap();
            assert_eq!(switched.title, "cellular respiration");
            assert!(switched.entries.is_empty());
            assert_eq!(switched.sessions.len(), 2);

            plato.submit("mitochondria is the powerhouse".into()).unwrap();
            let search_events = plato.submit("/search photosynthesis".into()).unwrap();
            let result = search_events
                .iter()
                .filter_map(|event| match event {
                    CoreEvent::EntryAdded(entry) if entry.kind == EntryKind::System => {
                        Some(entry.content.clone())
                    }
                    _ => None,
                })
                .find(|content| content.contains("photosynthesis"))
                .expect("search finds old user line");
            assert!(result.contains("[new session]"));
        }

        // Reopening lands in the same session and keeps history and data.
        {
            let mut plato = open(&path);
            let snapshot = plato.snapshot().unwrap();
            assert_eq!(snapshot.title, "cellular respiration");
            assert!(snapshot
                .entries
                .iter()
                .any(|entry| entry.content == "mitochondria is the powerhouse"));
            assert!(plato.history.iter().any(|line| line == "/new cellular respiration"));
            assert_eq!(snapshot.sessions.len(), 2);
            assert_eq!(snapshot.commands.len(), REGISTRY.len());

            let events = plato.submit("/resume new session".into()).unwrap();
            assert!(events
                .iter()
                .any(|event| matches!(event, CoreEvent::SessionSwitched { title, .. } if title == "new session")));
            let resumed = plato.snapshot().unwrap();
            assert_eq!(resumed.title, "new session");
            assert!(resumed
                .entries
                .iter()
                .any(|entry| entry.content == "photosynthesis turns light into sugar"));
        }
        cleanup(&path);
    }

    #[test]
    fn saves_user_message_before_running_commands_and_clear_keeps_data() {
        let path = temp_db_path("commands");
        let mut plato = open(&path);

        let events = plato.submit("/clear".into()).unwrap();
        assert!(matches!(
            events.first(),
            Some(CoreEvent::EntryAdded(entry)) if entry.kind == EntryKind::User && entry.content == "/clear"
        ));
        assert!(matches!(events.last(), Some(CoreEvent::ViewCleared)));

        // The data is still there after clearing the view.
        let hits = plato.search("/clear").unwrap();
        assert!(hits.is_empty() || hits.iter().all(|hit| !hit.content.starts_with('/')));
        let snapshot = plato.snapshot().unwrap();
        assert!(snapshot.entries.iter().any(|entry| entry.content == "/clear"));

        // Unknown commands report an error.
        let events = plato.submit("/nope".into()).unwrap();
        assert!(events.iter().any(|event| matches!(
            event,
            CoreEvent::EntryAdded(entry) if entry.kind == EntryKind::Error && entry.content.contains("unknown command: /nope")
        )));

        // /help is fed by the same single registry.
        let events = plato.submit("/help".into()).unwrap();
        let help_text: Vec<String> = events
            .iter()
            .filter_map(|event| match event {
                CoreEvent::EntryAdded(entry) if entry.kind == EntryKind::System => {
                    Some(entry.content.clone())
                }
                _ => None,
            })
            .collect();
        for spec in REGISTRY {
            assert!(
                help_text.iter().any(|line| line.contains(spec.info.name)),
                "missing help for {}",
                spec.info.name
            );
        }
        cleanup(&path);
    }

    #[test]
    fn resume_by_id_and_sessions_listing() {
        let path = temp_db_path("resume");
        let mut plato = open(&path);
        plato.submit("/new algebra".into()).unwrap();
        plato.submit("/new geometry".into()).unwrap();
        let events = plato.submit("/sessions".into()).unwrap();
        let listed: Vec<String> = events
            .iter()
            .filter_map(|event| match event {
                CoreEvent::EntryAdded(entry) => Some(entry.content.clone()),
                _ => None,
            })
            .collect();
        assert!(listed.iter().any(|line| line.contains("#1 new session")));
        assert!(listed.iter().any(|line| line.contains("#2 algebra")));
        assert!(listed.iter().any(|line| line.contains("#3 geometry")));

        assert_eq!(plato.resolve_session("alg").unwrap(), Some(2));
        assert_eq!(plato.resolve_session("3").unwrap(), Some(3));
        assert_eq!(plato.resolve_session("missing").unwrap(), None);

        let events = plato.submit("/resume algebra".into()).unwrap();
        assert!(events
            .iter()
            .any(|event| matches!(event, CoreEvent::SessionSwitched { session_id: 2, .. })));
        cleanup(&path);
    }

    #[test]
    fn search_handles_punctuation_and_does_not_match_the_search_command() {
        let path = temp_db_path("search");
        let mut plato = open(&path);
        plato
            .submit("Newton's second law: F = ma (force equals mass times acceleration)".into())
            .unwrap();
        let events = plato.submit("/search \"force\"".into()).unwrap();
        let results: Vec<String> = events
            .iter()
            .filter_map(|event| match event {
                CoreEvent::EntryAdded(entry) if entry.kind == EntryKind::System => {
                    Some(entry.content.clone())
                }
                _ => None,
            })
            .collect();
        assert_eq!(results.len(), 1);
        assert!(results[0].contains("Newton's second law"));
        assert!(!results[0].contains("/search"));
        cleanup(&path);
    }
}
