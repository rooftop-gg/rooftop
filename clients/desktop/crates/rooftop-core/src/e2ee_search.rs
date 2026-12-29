//! On-device SQLite FTS5 search index for locally decrypted E2EE messages
//! (`unicode61 remove_diacritics 2`, `PRAGMA secure_delete = ON`, owner-only permissions).

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use rusqlite::{Connection, params};

const MAX_INDEXED_MESSAGES: usize = 25_000;

#[cfg(unix)]
pub(crate) fn tighten_perms(path: &Path, is_dir: bool) {
    use std::os::unix::fs::PermissionsExt;
    let mode = if is_dir { 0o700 } else { 0o600 };
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
}

#[cfg(not(unix))]
pub(crate) fn tighten_perms(_path: &Path, _is_dir: bool) {}

/// One on-device FTS5 search hit returned from locally decrypted E2EE messages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalSearchHit {
    pub scope: String,
    pub target: String,
    pub msg_id: u64,
    pub author: String,
    pub name: String,
    pub text: String,
    pub attachment_names: String,
    pub at: u64,
}

/// Expand attachment filenames (`mon_doc_v2.pdf`, `myDoc.pdf`) into searchable tokens while keeping the
/// raw display filenames before a `\t` separator so UI rows render clean original filenames.
fn expand_attachment_names(names: &[String]) -> String {
    let raw_display: Vec<&str> = names
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if raw_display.is_empty() {
        return String::new();
    }
    let mut parts: Vec<String> = Vec::new();
    for trimmed in &raw_display {
        for seg in trimmed.split(|c: char| !c.is_alphanumeric()) {
            if seg.is_empty() {
                continue;
            }
            if seg != *trimmed {
                parts.push(seg.to_string());
            }
            let mut cur = String::new();
            let mut prev: Option<char> = None;
            let mut sub_count = 0usize;
            for ch in seg.chars() {
                let boundary = prev.is_some_and(|p| {
                    (p.is_lowercase() && ch.is_uppercase())
                        || (p.is_alphabetic() && ch.is_numeric())
                        || (p.is_numeric() && ch.is_alphabetic())
                });
                if boundary && !cur.is_empty() {
                    parts.push(std::mem::take(&mut cur));
                    sub_count += 1;
                }
                cur.push(ch);
                prev = Some(ch);
            }
            if sub_count > 0 && !cur.is_empty() {
                parts.push(cur);
            }
        }
    }
    let head = raw_display.join(", ");
    if parts.is_empty() {
        head
    } else {
        format!("{head}\t{}", parts.join(" "))
    }
}

/// Extract clean display filenames from the stored `attachment_names` column.
pub fn display_attachment_names(stored: &str) -> Vec<String> {
    stored
        .split('\t')
        .next()
        .unwrap_or("")
        .split(", ")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// On-device SQLite FTS5 index of decrypted E2EE messages (`unicode61 remove_diacritics 2`, `secure_delete = ON`).
pub struct LocalFtsSearchIndex {
    db_path: PathBuf,
    conn: Connection,
}

impl LocalFtsSearchIndex {
    pub fn open_at(db_path: PathBuf) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)?;
            tighten_perms(parent, true);
        }
        let conn = Connection::open(&db_path).context("open local fts5 db")?;
        tighten_perms(&db_path, false);
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA secure_delete = ON;
            CREATE TABLE IF NOT EXISTS e2ee_messages (
                rowid INTEGER PRIMARY KEY AUTOINCREMENT,
                msg_key TEXT NOT NULL UNIQUE,
                scope TEXT NOT NULL,
                target TEXT NOT NULL,
                msg_id INTEGER NOT NULL,
                author TEXT NOT NULL,
                name TEXT NOT NULL,
                text TEXT NOT NULL,
                attachment_names TEXT NOT NULL DEFAULT '',
                at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS e2ee_messages_by_target_at ON e2ee_messages (target, at DESC);
            CREATE VIRTUAL TABLE IF NOT EXISTS e2ee_messages_fts USING fts5(
                text,
                attachment_names,
                content='e2ee_messages',
                content_rowid='rowid',
                tokenize='unicode61 remove_diacritics 2'
            );
            CREATE TRIGGER IF NOT EXISTS e2ee_fts_ai AFTER INSERT ON e2ee_messages BEGIN
                INSERT INTO e2ee_messages_fts(rowid, text, attachment_names)
                VALUES (new.rowid, new.text, new.attachment_names);
            END;
            CREATE TRIGGER IF NOT EXISTS e2ee_fts_ad AFTER DELETE ON e2ee_messages BEGIN
                INSERT INTO e2ee_messages_fts(e2ee_messages_fts, rowid, text, attachment_names)
                VALUES ('delete', old.rowid, old.text, old.attachment_names);
            END;
            CREATE TRIGGER IF NOT EXISTS e2ee_fts_au AFTER UPDATE OF text, attachment_names ON e2ee_messages BEGIN
                INSERT INTO e2ee_messages_fts(e2ee_messages_fts, rowid, text, attachment_names)
                VALUES ('delete', old.rowid, old.text, old.attachment_names);
                INSERT INTO e2ee_messages_fts(rowid, text, attachment_names)
                VALUES (new.rowid, new.text, new.attachment_names);
            END;
            ",
        )
        .context("init e2ee fts5 schema")?;
        Ok(Self { db_path, conn })
    }

    pub fn index_message(
        &self,
        scope: &str,
        target: &str,
        msg_id: u64,
        author: &str,
        name: &str,
        text: &str,
        at: u64,
        attachment_names: &[String],
    ) {
        let msg_key = format!("{scope}:{msg_id}");
        let att_joined = expand_attachment_names(attachment_names);
        if let Err(err) = self.conn.execute(
            "INSERT INTO e2ee_messages (msg_key, scope, target, msg_id, author, name, text, attachment_names, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT (msg_key) DO UPDATE SET
               text = excluded.text,
               attachment_names = excluded.attachment_names,
               name = excluded.name",
            params![
                msg_key,
                scope,
                target,
                msg_id as i64,
                author,
                name,
                text,
                att_joined,
                at as i64
            ],
        ) {
            eprintln!("[rooftop-e2ee] fts5 index_message failed: {err}");
            return;
        }
        // Keep local index strictly bounded to MAX_INDEXED_MESSAGES rows.
        match self
            .conn
            .query_row("SELECT COUNT(*) FROM e2ee_messages", [], |r| r.get::<_, i64>(0))
        {
            Ok(count) if count as usize > MAX_INDEXED_MESSAGES => {
                let overflow = count - MAX_INDEXED_MESSAGES as i64;
                if let Err(err) = self.conn.execute(
                    "DELETE FROM e2ee_messages WHERE rowid IN (
                        SELECT rowid FROM e2ee_messages ORDER BY at ASC, rowid ASC LIMIT ?1
                    )",
                    params![overflow],
                ) {
                    eprintln!("[rooftop-e2ee] fts5 prune failed: {err}");
                }
            }
            Err(err) => eprintln!("[rooftop-e2ee] fts5 count failed: {err}"),
            _ => {}
        }
    }

    pub fn remove_message(&self, scope: &str, msg_id: u64) {
        let msg_key = format!("{scope}:{msg_id}");
        if let Err(err) = self
            .conn
            .execute("DELETE FROM e2ee_messages WHERE msg_key = ?1", params![msg_key])
        {
            eprintln!("[rooftop-e2ee] fts5 remove_message failed: {err}");
        }
    }

    pub fn search(
        &self,
        target: Option<&str>,
        raw_query: &str,
        oldest_first: bool,
        limit: usize,
    ) -> Vec<LocalSearchHit> {
        let tokens: Vec<String> = raw_query
            .split_whitespace()
            .filter(|w| !w.contains(':'))
            .flat_map(|w| {
                w.split(|c: char| !c.is_alphanumeric())
                    .filter(|seg| !seg.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .collect();
        if tokens.is_empty() {
            return Vec::new();
        }
        let fts_query = tokens
            .iter()
            .map(|w| format!("\"{}\"*", w.replace('"', "")))
            .collect::<Vec<_>>()
            .join(" AND ");
        let order = if oldest_first {
            "m.at ASC, m.msg_id ASC"
        } else {
            "m.at DESC, m.msg_id DESC"
        };
        let lim = limit.clamp(1, 200) as i64;

        let mut out = Vec::new();
        if let Some(tgt) = target {
            let sql = format!(
                "SELECT m.scope, m.target, m.msg_id, m.author, m.name, m.text, m.attachment_names, m.at
                 FROM e2ee_messages m
                 JOIN e2ee_messages_fts f ON f.rowid = m.rowid
                 WHERE m.target = ?1 AND e2ee_messages_fts MATCH ?2
                 ORDER BY {order}
                 LIMIT ?3"
            );
            match self.conn.prepare(&sql) {
                Ok(mut stmt) => match stmt.query_map(params![tgt, fts_query, lim], |r| {
                    Ok(LocalSearchHit {
                        scope: r.get(0)?,
                        target: r.get(1)?,
                        msg_id: r.get::<_, i64>(2)?.max(0) as u64,
                        author: r.get(3)?,
                        name: r.get(4)?,
                        text: r.get(5)?,
                        attachment_names: r.get::<_, String>(6).unwrap_or_default(),
                        at: r.get::<_, i64>(7)?.max(0) as u64,
                    })
                }) {
                    Ok(rows) => {
                        for row in rows {
                            match row {
                                Ok(hit) => out.push(hit),
                                Err(err) => eprintln!("[rooftop-e2ee] fts5 row decode failed: {err}"),
                            }
                        }
                    }
                    Err(err) => eprintln!("[rooftop-e2ee] fts5 query failed: {err}"),
                },
                Err(err) => eprintln!("[rooftop-e2ee] fts5 prepare failed: {err}"),
            }
        } else {
            let sql = format!(
                "SELECT m.scope, m.target, m.msg_id, m.author, m.name, m.text, m.attachment_names, m.at
                 FROM e2ee_messages m
                 JOIN e2ee_messages_fts f ON f.rowid = m.rowid
                 WHERE e2ee_messages_fts MATCH ?1
                 ORDER BY {order}
                 LIMIT ?2"
            );
            match self.conn.prepare(&sql) {
                Ok(mut stmt) => match stmt.query_map(params![fts_query, lim], |r| {
                    Ok(LocalSearchHit {
                        scope: r.get(0)?,
                        target: r.get(1)?,
                        msg_id: r.get::<_, i64>(2)?.max(0) as u64,
                        author: r.get(3)?,
                        name: r.get(4)?,
                        text: r.get(5)?,
                        attachment_names: r.get::<_, String>(6).unwrap_or_default(),
                        at: r.get::<_, i64>(7)?.max(0) as u64,
                    })
                }) {
                    Ok(rows) => {
                        for row in rows {
                            match row {
                                Ok(hit) => out.push(hit),
                                Err(err) => eprintln!("[rooftop-e2ee] fts5 row decode failed: {err}"),
                            }
                        }
                    }
                    Err(err) => eprintln!("[rooftop-e2ee] fts5 query failed: {err}"),
                },
                Err(err) => eprintln!("[rooftop-e2ee] fts5 prepare failed: {err}"),
            }
        }
        out
    }

    pub fn count(&self) -> usize {
        self.conn
            .query_row("SELECT COUNT(*) FROM e2ee_messages", [], |r| r.get::<_, i64>(0))
            .unwrap_or(0)
            .max(0) as usize
    }

    pub fn wipe(self) {
        let path = self.db_path.clone();
        drop(self.conn);
        for p in [
            path.clone(),
            path.with_extension("db-wal"),
            path.with_extension("db-shm"),
        ] {
            if let Err(err) = fs::remove_file(&p) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("[rooftop-e2ee] failed to remove search db {}: {err}", p.display());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_fts_indexes_compound_and_camelcase_attachment_names() {
        let dir = std::env::temp_dir().join(format!("rooftop-fts-att-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let idx = LocalFtsSearchIndex::open_at(dir.join("search.db")).expect("open fts");
        idx.index_message(
            "dm:1",
            "peer-1",
            42,
            "peer-1",
            "Ada",
            "",
            1000,
            &["mon_doc_v2.pdf".into(), "myRoadmap.md".into()],
        );
        let h_doc = idx.search(None, "doc", false, 10);
        assert_eq!(h_doc.len(), 1);
        assert_eq!(h_doc[0].msg_id, 42);
        assert_eq!(
            display_attachment_names(&h_doc[0].attachment_names),
            vec!["mon_doc_v2.pdf".to_string(), "myRoadmap.md".to_string()]
        );
        assert_eq!(idx.search(None, "roadmap", false, 10).len(), 1);
        assert_eq!(idx.search(None, "mon_doc_v2.pdf", false, 10).len(), 1);
        idx.wipe();
        let _ = fs::remove_dir_all(&dir);
    }
}
