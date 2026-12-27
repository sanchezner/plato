use crate::plato::{CoreEvent, Plato};
use crate::storage::entries::EntryKind;
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandInfo {
    pub name: &'static str,
    pub arguments: &'static str,
    pub help: &'static str,
    pub can_run_during_response: bool,
    pub completes: Option<&'static str>,
}

type Handler = fn(&mut Plato, &str, &mut Vec<CoreEvent>) -> Result<(), String>;

pub struct CommandSpec {
    pub info: CommandInfo,
    pub handler: Handler,
}

/// The single command registry that feeds both autocomplete and `/help`.
pub static REGISTRY: &[CommandSpec] = &[
    CommandSpec {
        info: CommandInfo {
            name: "/help",
            arguments: "",
            help: "List commands",
            can_run_during_response: true,
            completes: None,
        },
        handler: help,
    },
    CommandSpec {
        info: CommandInfo {
            name: "/new",
            arguments: "[title]",
            help: "Start a new session",
            can_run_during_response: false,
            completes: None,
        },
        handler: new_session,
    },
    CommandSpec {
        info: CommandInfo {
            name: "/resume",
            arguments: "<session>",
            help: "Switch to an existing session",
            can_run_during_response: false,
            completes: Some("session-titles"),
        },
        handler: resume,
    },
    CommandSpec {
        info: CommandInfo {
            name: "/sessions",
            arguments: "",
            help: "List sessions",
            can_run_during_response: true,
            completes: None,
        },
        handler: sessions,
    },
    CommandSpec {
        info: CommandInfo {
            name: "/search",
            arguments: "<text>",
            help: "Search past sessions",
            can_run_during_response: true,
            completes: None,
        },
        handler: search,
    },
    CommandSpec {
        info: CommandInfo {
            name: "/clear",
            arguments: "",
            help: "Clear the view, keep the data",
            can_run_during_response: false,
            completes: None,
        },
        handler: clear,
    },
];

pub fn info() -> Vec<CommandInfo> {
    REGISTRY.iter().map(|spec| spec.info.clone()).collect()
}

pub fn find(name: &str) -> Option<&'static CommandSpec> {
    REGISTRY.iter().find(|spec| spec.info.name == name)
}

/// Splits a line into a slash command name and its trimmed argument text.
pub fn parse(text: &str) -> Option<(&str, &str)> {
    let trimmed = text.trim();
    if !trimmed.starts_with('/') {
        return None;
    }
    match trimmed.find(char::is_whitespace) {
        Some(index) => {
            let (name, rest) = trimmed.split_at(index);
            Some((name, rest.trim()))
        }
        None => Some((trimmed, "")),
    }
}

fn help(plato: &mut Plato, _args: &str, events: &mut Vec<CoreEvent>) -> Result<(), String> {
    for spec in REGISTRY {
        let label = if spec.info.arguments.is_empty() {
            spec.info.name.to_string()
        } else {
            format!("{} {}", spec.info.name, spec.info.arguments)
        };
        let line = format!("{label:<24} {}", spec.info.help);
        plato.append_entry(EntryKind::System, &line, events)?;
    }
    Ok(())
}

fn new_session(plato: &mut Plato, args: &str, events: &mut Vec<CoreEvent>) -> Result<(), String> {
    let title = args.trim();
    plato.create_session(title, events)
}

fn resume(plato: &mut Plato, args: &str, events: &mut Vec<CoreEvent>) -> Result<(), String> {
    let query = args.trim();
    if query.is_empty() {
        plato.append_entry(
            EntryKind::Error,
            "usage: /resume <session> (see /sessions)",
            events,
        )?;
        return Ok(());
    }
    match plato.resolve_session(query)? {
        Some(id) => plato.switch_to_session(id, events),
        None => {
            plato.append_entry(EntryKind::Error, &format!("no session: {query}"), events)?;
            Ok(())
        }
    }
}

fn sessions(plato: &mut Plato, _args: &str, events: &mut Vec<CoreEvent>) -> Result<(), String> {
    let list = plato.sessions()?;
    for session in list {
        let marker = if session.id == plato.current_session_id {
            "*"
        } else {
            " "
        };
        let line = format!("{} #{} {}", marker, session.id, session.title);
        plato.append_entry(EntryKind::System, &line, events)?;
    }
    Ok(())
}

fn search(plato: &mut Plato, args: &str, events: &mut Vec<CoreEvent>) -> Result<(), String> {
    let query = args.trim();
    if query.is_empty() {
        plato.append_entry(EntryKind::Error, "usage: /search <text>", events)?;
        return Ok(());
    }
    let hits = plato.search(query)?;
    if hits.is_empty() {
        plato.append_entry(EntryKind::System, &format!("no matches for: {query}"), events)?;
        return Ok(());
    }
    for hit in hits {
        let content = format!("[{}] {}", hit.session_title, hit.content.replace('\n', " "));
        plato.append_entry(EntryKind::System, &content, events)?;
    }
    Ok(())
}

fn clear(plato: &mut Plato, _args: &str, events: &mut Vec<CoreEvent>) -> Result<(), String> {
    plato.clear_view(events);
    Ok(())
}
