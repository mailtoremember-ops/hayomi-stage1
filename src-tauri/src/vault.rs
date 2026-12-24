// vault.rs v3
// כל הלוגיקה של האחסון והמפתחות, ללא תלות ב-Tauri — כדי שאפשר לבדוק אותה ישירות.
//
// מבנה:
//  meta     : format_version, kdf_params, salt, wrapped_key
//  entries  : id, day (גלוי, עם אינדקס), created_at, updated_at, payload (מוצפן)
//  notes    : id, created_at, updated_at, position (סדר ידני, גלוי), payload (מוצפן)
//
// מפתח ראשי אקראי מצפין את כל ה-payloads. הסיסמה גוזרת רק מפתח עוטף (KEK)
// שעוטף את המפתח הראשי ב-wrapped_key. לכן שינוי סיסמה = עטיפה מחדש של
// 32 בייט בלבד, בלי לגעת באף רשומה.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, ToSql};
use thiserror::Error;
use zeroize::Zeroizing;

use crate::crypto::{self, CryptoError, KdfParams, Key32, Purpose};
use crate::models::*;

const FORMAT_VERSION: &[u8] = b"2";
const META_FORMAT: &str = "format_version";
const META_KDF: &str = "kdf_params";
const META_SALT: &str = "salt";
const META_WRAPPED: &str = "wrapped_key";

const ENTRY_COLS: &str = "id, day, created_at, updated_at, payload";

// ── שגיאות ──────────────────────────────────────────────────

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("שגיאת DB: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("{0}")]
    Crypto(#[from] CryptoError),
    #[error("שגיאת נתונים: {0}")]
    Json(#[from] serde_json::Error),
    #[error("האפליקציה נעולה")]
    Locked,
    #[error("סיסמה שגויה")]
    WrongPassword,
    #[error("סיסמה ישנה שגויה")]
    WrongOldPassword,
    #[error("הכספת כבר מאותחלת")]
    AlreadyInitialized,
    #[error("הכספת עדיין לא מאותחלת")]
    NotInitialized,
    #[error("רשומה לא נמצאה")]
    NotFound,
    #[error("{0}")]
    InvalidInput(String),
    #[error("פורמט קובץ לא נתמך")]
    UnsupportedFormat,
}

// ── מבנה הכספת ──────────────────────────────────────────────

pub struct Vault {
    conn: Connection,
    key: Option<Key32>,
    path: PathBuf,
    /// פרמטרי KDF לכספות חדשות ולשינוי סיסמה. כספת קיימת משתמשת במה ששמור ב-meta.
    default_kdf: KdfParams,
    #[cfg(test)]
    fail_before_commit: bool,
}

impl Vault {
    pub fn open(path: &Path) -> Result<Self, VaultError> {
        Self::open_with(path, KdfParams::DEFAULT)
    }

    pub fn open_with(path: &Path, default_kdf: KdfParams) -> Result<Self, VaultError> {
        default_kdf.validate()?;
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
        migrate(&conn)?;
        Ok(Vault {
            conn,
            key: None,
            path: path.to_path_buf(),
            default_kdf,
            #[cfg(test)]
            fail_before_commit: false,
        })
    }

    // ── מצב ומפתח ───────────────────────────────────────────

    pub fn is_initialized(&self) -> Result<bool, VaultError> {
        Ok(get_meta(&self.conn, META_WRAPPED)?.is_some())
    }

    fn key(&self) -> Result<&Key32, VaultError> {
        self.key.as_ref().ok_or(VaultError::Locked)
    }

    pub fn lock(&mut self) {
        // Drop של Key32 מוחק את המפתח מהזיכרון
        self.key = None;
    }

    #[cfg(test)]
    fn fail_point(&self) -> Result<(), VaultError> {
        if self.fail_before_commit {
            Err(VaultError::InvalidInput("כשל מדומה (בדיקה)".into()))
        } else {
            Ok(())
        }
    }

    #[cfg(not(test))]
    fn fail_point(&self) -> Result<(), VaultError> {
        Ok(())
    }

    // ── אתחול ופתיחה ────────────────────────────────────────

    /// יוצר כספת חדשה. כל הכתיבות ל-meta בטרנזקציה אחת: או שהכספת קיימת
    /// במלואה, או שלא קיימת בכלל (אין מצב ביניים של "salt בלי מפתח").
    /// בסיום הכספת פתוחה.
    pub fn initialize(&mut self, password: &str) -> Result<(), VaultError> {
        check_password(password)?;
        if self.is_initialized()? {
            return Err(VaultError::AlreadyInitialized);
        }

        let salt = crypto::generate_salt();
        let kdf = self.default_kdf;
        let kek = crypto::derive_kek(password, &salt, &kdf)?;
        let master = crypto::generate_master_key();
        let wrapped = crypto::encrypt(&master.0, &kek, Purpose::Wrap)?;

        let tx = self.conn.unchecked_transaction()?;
        set_meta(&tx, META_FORMAT, FORMAT_VERSION)?;
        set_meta(&tx, META_KDF, &kdf.to_bytes())?;
        set_meta(&tx, META_SALT, &salt)?;
        set_meta(&tx, META_WRAPPED, &wrapped)?;
        tx.commit()?;

        self.key = Some(master);
        Ok(())
    }

    /// פותח כספת קיימת. סיסמה שגויה = פענוח המפתח העטוף נכשל (תג GCM).
    pub fn unlock(&mut self, password: &str) -> Result<(), VaultError> {
        let (salt, kdf, wrapped) = self.read_key_material()?;
        let kek = crypto::derive_kek(password, &salt, &kdf)?;
        let master = unwrap_master(&wrapped, &kek).map_err(|_| VaultError::WrongPassword)?;
        self.key = Some(master);
        Ok(())
    }

    fn read_key_material(&self) -> Result<(Vec<u8>, KdfParams, Vec<u8>), VaultError> {
        let salt = get_meta(&self.conn, META_SALT)?.ok_or(VaultError::NotInitialized)?;
        let kdf_bytes = get_meta(&self.conn, META_KDF)?.ok_or(VaultError::NotInitialized)?;
        let wrapped = get_meta(&self.conn, META_WRAPPED)?.ok_or(VaultError::NotInitialized)?;
        let kdf = KdfParams::from_bytes(&kdf_bytes)?;
        Ok((salt, kdf, wrapped))
    }

    // ── שינוי סיסמה ─────────────────────────────────────────

    /// שלבים:
    ///  1. אימות הסיסמה הישנה מול המפתח העטוף
    ///  2. גיבוי אוטומטי (VACUUM INTO) לצד הקובץ
    ///  3. salt חדש + KEK חדש + עטיפה מחדש של אותו מפתח ראשי
    ///  4. בתוך הטרנזקציה: קריאה חזרה וגזירה מחדש מהסיסמה החדשה —
    ///     רק אם המפתח הראשי נפתח זהה, מבצעים COMMIT
    /// הרשומות עצמן לא משתנות (המפתח הראשי נשאר).
    pub fn change_password(&mut self, old: &str, new: &str) -> Result<(), VaultError> {
        check_password(new)?;
        let active = self.key()?;

        let (salt, kdf, wrapped) = self.read_key_material()?;
        let old_kek = crypto::derive_kek(old, &salt, &kdf)?;
        let master = unwrap_master(&wrapped, &old_kek).map_err(|_| VaultError::WrongOldPassword)?;
        if master.0 != active.0 {
            // לא אמור לקרות; הגנה מפני מצב לא עקבי
            return Err(VaultError::InvalidInput("מפתח פעיל אינו תואם את הכספת".into()));
        }

        self.backup("before-password-change")?;

        let new_salt = crypto::generate_salt();
        let new_kdf = self.default_kdf;
        let new_kek = crypto::derive_kek(new, &new_salt, &new_kdf)?;
        let new_wrapped = crypto::encrypt(&master.0, &new_kek, Purpose::Wrap)?;

        let tx = self.conn.unchecked_transaction()?;
        set_meta(&tx, META_KDF, &new_kdf.to_bytes())?;
        set_meta(&tx, META_SALT, &new_salt)?;
        set_meta(&tx, META_WRAPPED, &new_wrapped)?;

        // אימות לפני COMMIT: קוראים מה-DB ופותחים עם הסיסמה החדשה
        let salt_rb = get_meta(&tx, META_SALT)?.ok_or(VaultError::NotInitialized)?;
        let kdf_rb = KdfParams::from_bytes(
            &get_meta(&tx, META_KDF)?.ok_or(VaultError::NotInitialized)?,
        )?;
        let wrapped_rb = get_meta(&tx, META_WRAPPED)?.ok_or(VaultError::NotInitialized)?;
        let kek_rb = crypto::derive_kek(new, &salt_rb, &kdf_rb)?;
        let master_rb = unwrap_master(&wrapped_rb, &kek_rb)?;
        if master_rb.0 != master.0 {
            return Err(VaultError::InvalidInput("אימות הסיסמה החדשה נכשל — לא בוצע שינוי".into()));
        }

        self.fail_point()?;
        tx.commit()?;
        Ok(())
    }

    // ── גיבוי ───────────────────────────────────────────────

    /// יוצר עותק עקבי של ה-DB (כולל תוכן ה-WAL) לצד הקובץ המקורי.
    /// הגיבוי מכיל רק נתונים מוצפנים, אך גם את ה-wrapped_key של אותו רגע —
    /// כלומר הוא נפתח עם הסיסמה שהיתה בתוקף בזמן הגיבוי.
    pub fn backup(&self, label: &str) -> Result<PathBuf, VaultError> {
        let stamp: String = self.conn.query_row(
            "SELECT strftime('%Y%m%d-%H%M%S','now')",
            [],
            |r| r.get::<_, String>(0),
        )?;
        let dir = self.path.parent().unwrap_or_else(|| Path::new("."));
        let mut target = dir.join(format!("journal.v2.{}.{}.db", label, stamp));
        let mut n = 1;
        while target.exists() {
            target = dir.join(format!("journal.v2.{}.{}-{}.db", label, stamp, n));
            n += 1;
        }
        let quoted = target.to_string_lossy().replace('\'', "''");
        self.conn.execute_batch(&format!("VACUUM INTO '{}';", quoted))?;
        Ok(target)
    }

    // ── זמן ─────────────────────────────────────────────────

    /// UTC בפורמט זהה ל-toISOString של JS: YYYY-MM-DDTHH:MM:SS.mmmZ
    fn now_ts(&self) -> Result<String, VaultError> {
        Ok(self.conn.query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            [],
            |r| r.get::<_, String>(0),
        )?)
    }

    // ── רשומות ──────────────────────────────────────────────

    /// created_at אופציונלי (UTC). day אופציונלי — היום המקומי שהלקוח מחשב.
    /// בלי day, מחושב מ-created_at (UTC) — תאימות לממשק הישן.
    pub fn create_entry(
        &self,
        new: &NewEntry,
        created_at: Option<&str>,
        day: Option<&str>,
    ) -> Result<Entry, VaultError> {
        let key = self.key()?;
        validate_rating(new.rating)?;
        validate_html(&new.html)?;

        let created = match created_at {
            Some(ts) => normalize_ts(ts)?,
            None => self.now_ts()?,
        };
        let day = match day {
            Some(d) => {
                validate_day(d)?;
                d.to_string()
            }
            None => created[..10].to_string(),
        };

        let payload = seal(
            key,
            Purpose::Entry,
            &EntryPayload {
                content: new.content.clone(),
                html: new.html.clone(),
                tone: new.tone,
                rating: new.rating,
                category: new.category.clone(),
            },
        )?;

        self.conn.execute(
            "INSERT INTO entries (day, created_at, updated_at, payload)
             VALUES (?1, ?2, ?2, ?3)",
            params![day, created, payload],
        )?;
        self.get_entry(self.conn.last_insert_rowid())
    }

    pub fn get_entry(&self, id: i64) -> Result<Entry, VaultError> {
        let sql = format!("SELECT {} FROM entries WHERE id = ?1", ENTRY_COLS);
        let mut found = self.query_entries(&sql, &[&id as &dyn ToSql])?;
        found.pop().ok_or(VaultError::NotFound)
    }

    pub fn get_entries(&self) -> Result<Vec<Entry>, VaultError> {
        let sql = format!(
            "SELECT {} FROM entries ORDER BY created_at ASC, id ASC",
            ENTRY_COLS
        );
        self.query_entries(&sql, &[])
    }

    /// כל הרשומות של יום מקומי אחד — שאילתה על אינדקס, מפענחת רק את היום הזה
    pub fn get_entries_by_day(&self, day: &str) -> Result<Vec<Entry>, VaultError> {
        validate_day(day)?;
        let sql = format!(
            "SELECT {} FROM entries WHERE day = ?1 ORDER BY created_at ASC, id ASC",
            ENTRY_COLS
        );
        self.query_entries(&sql, &[&day as &dyn ToSql])
    }

    pub fn update_entry(&self, upd: &UpdateEntry) -> Result<Entry, VaultError> {
        let key = self.key()?;
        validate_rating(upd.rating)?;
        validate_html(&upd.html)?;

        let payload = seal(
            key,
            Purpose::Entry,
            &EntryPayload {
                content: upd.content.clone(),
                html: upd.html.clone(),
                tone: upd.tone,
                rating: upd.rating,
                category: upd.category.clone(),
            },
        )?;
        let now = self.now_ts()?;
        let changed = self.conn.execute(
            "UPDATE entries SET payload = ?1, updated_at = ?2 WHERE id = ?3",
            params![payload, now, upd.id],
        )?;
        if changed == 0 {
            return Err(VaultError::NotFound);
        }
        self.get_entry(upd.id)
    }

    pub fn delete_entry(&self, id: i64) -> Result<DeleteResult, VaultError> {
        self.key()?;
        self.conn
            .execute("DELETE FROM entries WHERE id = ?1", params![id])?;
        Ok(DeleteResult { success: true })
    }

    /// סינון תאריכים ב-SQL (פרמטרים מאוגדים, על העמודה הגלויה day);
    /// סינון תוכן, קטגוריה וטון אחרי פענוח.
    pub fn search_entries(&self, p: &SearchParams) -> Result<Vec<Entry>, VaultError> {
        let mut sql = format!("SELECT {} FROM entries WHERE 1=1", ENTRY_COLS);
        let mut args: Vec<String> = Vec::new();

        if let Some(from) = non_empty(&p.date_from) {
            validate_day(from)?;
            sql.push_str(" AND day >= ?");
            args.push(from.to_string());
        }
        if let Some(to) = non_empty(&p.date_to) {
            validate_day(to)?;
            sql.push_str(" AND day <= ?");
            args.push(to.to_string());
        }
        sql.push_str(" ORDER BY created_at ASC, id ASC");

        let refs: Vec<&dyn ToSql> = args.iter().map(|s| s as &dyn ToSql).collect();
        let mut entries = self.query_entries(&sql, &refs)?;

        if let Some(tone) = p.tone {
            entries.retain(|e| e.tone == Some(tone));
        }
        if let Some(q) = non_empty(&p.query) {
            let q = q.to_lowercase();
            entries.retain(|e| e.content.to_lowercase().contains(&q));
        }
        if let Some(c) = non_empty(&p.category) {
            let c = c.to_lowercase();
            entries.retain(|e| {
                e.category
                    .as_deref()
                    .map(|x| x.to_lowercase().contains(&c))
                    .unwrap_or(false)
            });
        }
        Ok(entries)
    }

    /// שמות הקטגוריות בלבד (עם מספר הרשומות), מהנפוצה לנדירה.
    /// התוכן המפוענח לא יוצא מכאן.
    pub fn get_categories(&self) -> Result<Vec<(String, usize)>, VaultError> {
        let mut counts = std::collections::HashMap::<String, usize>::new();
        for entry in self.get_entries()? {
            if let Some(name) = entry.category.as_deref().map(str::trim) {
                if !name.is_empty() {
                    *counts.entry(name.to_string()).or_default() += 1;
                }
            }
        }
        let mut out: Vec<_> = counts.into_iter().collect();
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        Ok(out)
    }

    fn query_entries(&self, sql: &str, args: &[&dyn ToSql]) -> Result<Vec<Entry>, VaultError> {
        let key = self.key()?;
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(args, raw_entry)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(decode_entry(key, row?)?);
        }
        Ok(out)
    }

    // ── פתקים ───────────────────────────────────────────────

    pub fn create_note(&self, new: &NewNote) -> Result<Note, VaultError> {
        let key = self.key()?;
        validate_html(&new.html)?;
        let payload = seal(
            key,
            Purpose::Note,
            &NotePayload {
                title: new.title.clone(),
                content: new.content.clone(),
                html: new.html.clone(),
            },
        )?;
        let now = self.now_ts()?;
        self.conn.execute(
            "INSERT INTO notes (created_at, updated_at, position, payload)
             VALUES (?1, ?1, (SELECT COALESCE(MIN(position), 1) - 1 FROM notes), ?2)",
            params![now, payload],
        )?;
        self.get_note(self.conn.last_insert_rowid())
    }

    pub fn get_note(&self, id: i64) -> Result<Note, VaultError> {
        let mut found = self.query_notes(
            "SELECT id, created_at, updated_at, payload FROM notes WHERE id = ?1",
            &[&id as &dyn ToSql],
        )?;
        found.pop().ok_or(VaultError::NotFound)
    }

    pub fn get_notes(&self) -> Result<Vec<Note>, VaultError> {
        self.query_notes(
            "SELECT id, created_at, updated_at, payload FROM notes
             ORDER BY position ASC, id DESC",
            &[],
        )
    }

    pub fn update_note(&self, upd: &UpdateNote) -> Result<Note, VaultError> {
        let key = self.key()?;
        validate_html(&upd.html)?;
        let payload = seal(
            key,
            Purpose::Note,
            &NotePayload {
                title: upd.title.clone(),
                content: upd.content.clone(),
                html: upd.html.clone(),
            },
        )?;
        let now = self.now_ts()?;
        let changed = self.conn.execute(
            "UPDATE notes SET payload = ?1, updated_at = ?2 WHERE id = ?3",
            params![payload, now, upd.id],
        )?;
        if changed == 0 {
            return Err(VaultError::NotFound);
        }
        self.get_note(upd.id)
    }

    /// קובע את סדר הפתקים: ids = כל הפתקים הקיימים, מלמעלה למטה.
    /// הרשימה חייבת להתאים בדיוק לפתקים הקיימים (בלי חסרים, כפולים או לא-קיימים);
    /// אחרת לא משתנה כלום. הכתיבה בטרנזקציה אחת. עריכת תוכן לא משנה סדר.
    pub fn reorder_notes(&self, ids: &[i64]) -> Result<(), VaultError> {
        self.key()?;

        let mut existing: Vec<i64> = {
            let mut stmt = self.conn.prepare("SELECT id FROM notes")?;
            let rows = stmt.query_map([], |r| r.get::<_, i64>(0))?;
            let mut v = Vec::new();
            for r in rows {
                v.push(r?);
            }
            v
        };
        existing.sort_unstable();
        let mut wanted = ids.to_vec();
        wanted.sort_unstable();
        if wanted != existing {
            return Err(VaultError::InvalidInput(
                "רשימת הפתקים אינה תואמת את הקיימים — הסדר לא עודכן".into(),
            ));
        }

        let tx = self.conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare("UPDATE notes SET position = ?1 WHERE id = ?2")?;
            for (i, id) in ids.iter().enumerate() {
                stmt.execute(params![(i as i64) + 1, id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete_note(&self, id: i64) -> Result<DeleteResult, VaultError> {
        self.key()?;
        self.conn
            .execute("DELETE FROM notes WHERE id = ?1", params![id])?;
        Ok(DeleteResult { success: true })
    }

    fn query_notes(&self, sql: &str, args: &[&dyn ToSql]) -> Result<Vec<Note>, VaultError> {
        let key = self.key()?;
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(args, |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Vec<u8>>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, created_at, updated_at, blob) = row?;
            let p: NotePayload = open_json(key, Purpose::Note, &blob)?;
            out.push(Note {
                id,
                title: p.title,
                content: p.content,
                html: p.html,
                created_at,
                updated_at,
            });
        }
        Ok(out)
    }
}

// ── עזר: סכמה ו-meta ────────────────────────────────────────

fn migrate(conn: &Connection) -> Result<(), VaultError> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS meta (
            key   TEXT PRIMARY KEY,
            value BLOB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS entries (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            day        TEXT NOT NULL,   -- יום מקומי YYYY-MM-DD (גלוי)
            created_at TEXT NOT NULL,   -- UTC (גלוי, לסדר בתוך היום)
            updated_at TEXT NOT NULL,
            payload    BLOB NOT NULL    -- מוצפן
        );
        CREATE INDEX IF NOT EXISTS idx_entries_day ON entries (day, created_at, id);

        CREATE TABLE IF NOT EXISTS notes (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            position   INTEGER NOT NULL DEFAULT 0,  -- סדר ברשימה; קטן = למעלה
            payload    BLOB NOT NULL    -- מוצפן
        );
        ",
    )?;
    ensure_notes_position(conn)?;

    match get_meta(conn, META_FORMAT)? {
        None => Ok(()),
        Some(v) if v.as_slice() == FORMAT_VERSION => Ok(()),
        Some(_) => Err(VaultError::UnsupportedFormat),
    }
}

/// שדרוג מסד קיים שנוצר לפני שהיה סדר ידני לפתקים: מוסיף את העמודה position
/// ומדרג את הפתקים בסדר שהיה מוצג עד עכשיו (עריכה אחרונה למעלה) —
/// כך שום דבר לא זז עד שהמשתמש משנה סדר. בטרנזקציה אחת; אם העמודה כבר קיימת — לא עושה כלום.
fn ensure_notes_position(conn: &Connection) -> Result<(), VaultError> {
    let has_column = {
        let mut stmt = conn.prepare(
            "SELECT 1 FROM pragma_table_info('notes') WHERE name = 'position'",
        )?;
        stmt.exists([])?
    };
    if has_column {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "
        ALTER TABLE notes ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
        UPDATE notes SET position = (
            SELECT COUNT(*) FROM notes AS n2
            WHERE n2.updated_at > notes.updated_at
               OR (n2.updated_at = notes.updated_at AND n2.id > notes.id)
        ) + 1;
        ",
    )?;
    tx.commit()?;
    Ok(())
}

fn get_meta(conn: &Connection, key: &str) -> Result<Option<Vec<u8>>, VaultError> {
    let mut stmt = conn.prepare("SELECT value FROM meta WHERE key = ?1")?;
    let mut rows = stmt.query(params![key])?;
    let found = match rows.next()? {
        Some(row) => Some(row.get::<_, Vec<u8>>(0)?),
        None => None,
    };
    Ok(found)
}

fn set_meta(conn: &Connection, key: &str, value: &[u8]) -> Result<(), VaultError> {
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

fn unwrap_master(wrapped: &[u8], kek: &Key32) -> Result<Key32, CryptoError> {
    let plain = Zeroizing::new(crypto::decrypt(wrapped, kek, Purpose::Wrap)?);
    Key32::from_slice(&plain)
}

// ── עזר: payloads ───────────────────────────────────────────

fn seal<T: serde::Serialize>(key: &Key32, purpose: Purpose, value: &T) -> Result<Vec<u8>, VaultError> {
    let json = Zeroizing::new(serde_json::to_vec(value)?);
    Ok(crypto::encrypt(&json, key, purpose)?)
}

fn open_json<T: serde::de::DeserializeOwned>(
    key: &Key32,
    purpose: Purpose,
    blob: &[u8],
) -> Result<T, VaultError> {
    let plain = Zeroizing::new(crypto::decrypt(blob, key, purpose)?);
    Ok(serde_json::from_slice(&plain)?)
}

struct RawEntry {
    id: i64,
    day: String,
    created_at: String,
    updated_at: String,
    payload: Vec<u8>,
}

fn raw_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawEntry> {
    Ok(RawEntry {
        id: row.get(0)?,
        day: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
        payload: row.get(4)?,
    })
}

fn decode_entry(key: &Key32, raw: RawEntry) -> Result<Entry, VaultError> {
    let p: EntryPayload = open_json(key, Purpose::Entry, &raw.payload)?;
    Ok(Entry {
        id: raw.id,
        day: raw.day,
        content: p.content,
        html: p.html,
        tone: p.tone,
        rating: p.rating,
        category: p.category,
        created_at: raw.created_at,
        updated_at: raw.updated_at,
    })
}

// ── עזר: ולידציה ────────────────────────────────────────────

fn non_empty(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|x| !x.is_empty())
}

fn check_password(p: &str) -> Result<(), VaultError> {
    if p.is_empty() {
        Err(VaultError::InvalidInput("הסיסמה ריקה".into()))
    } else {
        Ok(())
    }
}

/// ה-HTML המנוקה נוצר ונבדק בצד ה-JS (sanitize.js); כאן רק הגנה מגודל חריג.
const MAX_HTML_LEN: usize = 2_000_000;

fn validate_html(h: &Option<String>) -> Result<(), VaultError> {
    match h {
        Some(s) if s.len() > MAX_HTML_LEN => {
            Err(VaultError::InvalidInput("התוכן גדול מדי".into()))
        }
        _ => Ok(()),
    }
}

fn validate_rating(r: Option<i64>) -> Result<(), VaultError> {
    match r {
        Some(v) if !(1..=10).contains(&v) => {
            Err(VaultError::InvalidInput("דירוג חייב להיות בין 1 ל-10".into()))
        }
        _ => Ok(()),
    }
}

/// קורא ספרות b[from..to] כמספר; None אם יש תו שאינו ספרה
fn num(b: &[u8], from: usize, to: usize) -> Option<u32> {
    let mut n: u32 = 0;
    for &c in b.get(from..to)? {
        if !c.is_ascii_digit() {
            return None;
        }
        n = n * 10 + (c - b'0') as u32;
    }
    Some(n)
}

/// בודק את 10 הבתים הראשונים: YYYY-MM-DD
fn valid_ymd(b: &[u8]) -> bool {
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    match (num(b, 0, 4), num(b, 5, 7), num(b, 8, 10)) {
        (Some(_), Some(m), Some(d)) => (1..=12).contains(&m) && (1..=31).contains(&d),
        _ => false,
    }
}

pub fn validate_day(s: &str) -> Result<(), VaultError> {
    if s.len() == 10 && s.is_ascii() && valid_ymd(s.as_bytes()) {
        Ok(())
    } else {
        Err(VaultError::InvalidInput("תאריך לא תקין (נדרש YYYY-MM-DD)".into()))
    }
}

/// מקבל YYYY-MM-DDTHH:MM:SS[.fff]Z ומחזיר תמיד עם שלוש ספרות אחרי הנקודה
pub fn normalize_ts(s: &str) -> Result<String, VaultError> {
    let bad = || VaultError::InvalidInput("חותמת זמן לא תקינה".into());

    if !s.is_ascii() || s.len() < 20 || !s.ends_with('Z') {
        return Err(bad());
    }
    let b = s.as_bytes();
    if !valid_ymd(b) || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return Err(bad());
    }
    match (num(b, 11, 13), num(b, 14, 16), num(b, 17, 19)) {
        (Some(h), Some(mi), Some(se)) if h < 24 && mi < 60 && se < 60 => {}
        _ => return Err(bad()),
    }

    let rest = &s[19..s.len() - 1];
    let frac = if rest.is_empty() {
        "000".to_string()
    } else {
        let digits = rest.strip_prefix('.').ok_or_else(bad)?;
        if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) {
            return Err(bad());
        }
        let mut f: String = digits.chars().take(3).collect();
        while f.len() < 3 {
            f.push('0');
        }
        f
    };
    Ok(format!("{}.{}Z", &s[..19], frac))
}

// ── בדיקות ──────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// פרמטרי KDF קלים — מהירות הבדיקות. הפרמטרים האמיתיים נבדקים ב-crypto.rs
    const TEST_KDF: KdfParams = KdfParams { m_kib: 256, t: 1, p: 1 };

    fn new_vault(dir: &Path) -> Vault {
        Vault::open_with(&dir.join("v.db"), TEST_KDF).unwrap()
    }

    /// כספת חדשה ופתוחה
    fn fresh(dir: &Path, pw: &str) -> Vault {
        let mut v = new_vault(dir);
        v.initialize(pw).unwrap();
        v
    }

    fn ne(content: &str) -> NewEntry {
        NewEntry { content: content.into(), tone: None, rating: None, category: None, html: None }
    }

    fn full_entry(content: &str, tone: Tone, rating: i64, cat: &str) -> NewEntry {
        NewEntry {
            content: content.into(),
            tone: Some(tone),
            rating: Some(rating),
            category: Some(cat.into()), html: None }
    }

    // ── אתחול ופתיחה ────────────────────────────────────────

    #[test]
    fn fresh_vault_is_not_initialized_and_unlock_fails() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = new_vault(dir.path());
        assert!(!v.is_initialized().unwrap());
        assert!(matches!(v.unlock("x"), Err(VaultError::NotInitialized)));
        assert!(matches!(v.get_entries(), Err(VaultError::Locked)));
    }

    #[test]
    fn initialize_twice_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = fresh(dir.path(), "pw");
        assert!(matches!(v.initialize("other"), Err(VaultError::AlreadyInitialized)));
        // והסיסמה המקורית נשארת בתוקף
        v.lock();
        assert!(v.unlock("pw").is_ok());
    }

    #[test]
    fn empty_password_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = new_vault(dir.path());
        assert!(matches!(v.initialize(""), Err(VaultError::InvalidInput(_))));
        assert!(!v.is_initialized().unwrap());
    }

    #[test]
    fn wrong_password_is_rejected_and_stays_locked() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = fresh(dir.path(), "right");
        v.lock();
        assert!(matches!(v.unlock("wrong"), Err(VaultError::WrongPassword)));
        assert!(matches!(v.get_entries(), Err(VaultError::Locked)));
        v.unlock("right").unwrap();
        assert!(v.get_entries().is_ok());
    }

    #[test]
    fn lock_blocks_every_data_operation() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = fresh(dir.path(), "pw");
        let e = v.create_entry(&ne("a"), None, None).unwrap();
        let n = v.create_note(&NewNote { title: "t".into(), content: "c".into(), html: None }).unwrap();
        v.lock();

        assert!(matches!(v.get_entries(), Err(VaultError::Locked)));
        assert!(matches!(v.get_entry(e.id), Err(VaultError::Locked)));
        assert!(matches!(v.get_entries_by_day("2024-01-01"), Err(VaultError::Locked)));
        assert!(matches!(v.create_entry(&ne("b"), None, None), Err(VaultError::Locked)));
        assert!(matches!(v.search_entries(&SearchParams::default()), Err(VaultError::Locked)));
        assert!(matches!(v.delete_entry(e.id), Err(VaultError::Locked)));
        assert!(matches!(v.get_notes(), Err(VaultError::Locked)));
        assert!(matches!(v.get_note(n.id), Err(VaultError::Locked)));
        assert!(matches!(v.delete_note(n.id), Err(VaultError::Locked)));
        assert!(matches!(v.change_password("pw", "x"), Err(VaultError::Locked)));
    }

    #[test]
    fn data_survives_close_and_reopen_of_a_real_file() {
        let dir = tempfile::tempdir().unwrap();
        {
            let v = fresh(dir.path(), "pw1");
            v.create_entry(
                &full_entry("שלום עולם 🔐", Tone::Positive, 7, "עבודה"),
                Some("2024-03-05T10:20:30.000Z"),
                Some("2024-03-05"),
            )
            .unwrap();
            v.create_note(&NewNote { title: "כותרת".into(), content: "גוף הפתק".into(), html: None })
                .unwrap();
        } // הכספת נסגרת כאן

        let mut v = new_vault(dir.path());
        assert!(v.is_initialized().unwrap());
        assert!(matches!(v.unlock("wrong"), Err(VaultError::WrongPassword)));
        v.unlock("pw1").unwrap();

        let entries = v.get_entries().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].content, "שלום עולם 🔐");
        assert_eq!(entries[0].tone, Some(Tone::Positive));
        assert_eq!(entries[0].rating, Some(7));
        assert_eq!(entries[0].category.as_deref(), Some("עבודה"));
        assert_eq!(entries[0].day, "2024-03-05");
        assert_eq!(entries[0].created_at, "2024-03-05T10:20:30.000Z");

        let notes = v.get_notes().unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "כותרת");
        assert_eq!(notes[0].content, "גוף הפתק");
    }

    // ── אחסון: מה גלוי ומה מוצפן ────────────────────────────

    #[test]
    fn plaintext_never_appears_in_the_database_file() {
        let dir = tempfile::tempdir().unwrap();
        {
            let v = fresh(dir.path(), "pw");
            v.create_entry(
                &full_entry("מילה-סודית-ייחודית", Tone::Negative, 3, "קטגוריה-סודית"),
                None,
                None,
            )
            .unwrap();
            v.create_note(&NewNote { title: "כותרת-סודית".into(), content: "תוכן-סודי".into(), html: None })
                .unwrap();
            // מכריחים כתיבה מה-WAL לקובץ הראשי
            v.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
        }
        let mut bytes = std::fs::read(dir.path().join("v.db")).unwrap();
        if let Ok(wal) = std::fs::read(dir.path().join("v.db-wal")) {
            bytes.extend(wal);
        }
        for secret in ["מילה-סודית-ייחודית", "קטגוריה-סודית", "כותרת-סודית", "תוכן-סודי"] {
            let needle = secret.as_bytes();
            assert!(
                !bytes.windows(needle.len()).any(|w| w == needle),
                "הטקסט '{}' נמצא גלוי בקובץ",
                secret
            );
        }
    }

    #[test]
    fn note_blob_cannot_be_swapped_into_an_entry() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let e = v.create_entry(&ne("רשומה"), None, None).unwrap();
        let n = v.create_note(&NewNote { title: "פתק".into(), content: "x".into(), html: None }).unwrap();

        let note_blob: Vec<u8> = v
            .conn
            .query_row("SELECT payload FROM notes WHERE id = ?1", params![n.id], |r| r.get(0))
            .unwrap();
        v.conn
            .execute("UPDATE entries SET payload = ?1 WHERE id = ?2", params![note_blob, e.id])
            .unwrap();
        assert!(matches!(v.get_entry(e.id), Err(VaultError::Crypto(_))));
    }

    #[test]
    fn tampered_payload_is_detected() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let e = v.create_entry(&ne("רשומה"), None, None).unwrap();
        let mut blob: Vec<u8> = v
            .conn
            .query_row("SELECT payload FROM entries WHERE id = ?1", params![e.id], |r| r.get(0))
            .unwrap();
        let last = blob.len() - 1;
        blob[last] ^= 0x01;
        v.conn
            .execute("UPDATE entries SET payload = ?1 WHERE id = ?2", params![blob, e.id])
            .unwrap();
        assert!(v.get_entry(e.id).is_err());
    }

    // ── שינוי סיסמה ─────────────────────────────────────────

    #[test]
    fn change_password_twice_in_a_row_keeps_all_data() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut v = fresh(dir.path(), "A");
            v.create_entry(&full_entry("לפני", Tone::Neutral, 5, "x"), None, None).unwrap();
            v.create_note(&NewNote { title: "פתק".into(), content: "תוכן".into(), html: None }).unwrap();
            v.change_password("A", "B").unwrap();
            // עובדים ישר אחרי השינוי, באותה הפעלה
            v.create_entry(&ne("אחרי B"), None, None).unwrap();
            assert_eq!(v.get_entries().unwrap().len(), 2);
        }
        {
            let mut v = new_vault(dir.path());
            assert!(matches!(v.unlock("A"), Err(VaultError::WrongPassword)));
            v.unlock("B").unwrap();
            assert_eq!(v.get_entries().unwrap().len(), 2);
            v.change_password("B", "C").unwrap();
            v.create_entry(&ne("אחרי C"), None, None).unwrap();
        }
        {
            let mut v = new_vault(dir.path());
            assert!(matches!(v.unlock("A"), Err(VaultError::WrongPassword)));
            assert!(matches!(v.unlock("B"), Err(VaultError::WrongPassword)));
            v.unlock("C").unwrap();
            let entries = v.get_entries().unwrap();
            assert_eq!(entries.len(), 3);
            assert_eq!(entries[0].content, "לפני");
            assert_eq!(v.get_notes().unwrap()[0].content, "תוכן");
        }
    }

    #[test]
    fn change_password_with_wrong_old_password_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut v = fresh(dir.path(), "A");
            v.create_entry(&ne("חשוב"), None, None).unwrap();
            assert!(matches!(
                v.change_password("zzz", "B"),
                Err(VaultError::WrongOldPassword)
            ));
        }
        let mut v = new_vault(dir.path());
        assert!(matches!(v.unlock("B"), Err(VaultError::WrongPassword)));
        v.unlock("A").unwrap();
        assert_eq!(v.get_entries().unwrap()[0].content, "חשוב");
    }

    #[test]
    fn change_password_to_empty_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = fresh(dir.path(), "A");
        assert!(matches!(v.change_password("A", ""), Err(VaultError::InvalidInput(_))));
    }

    #[test]
    fn failure_before_commit_leaves_old_password_working() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut v = fresh(dir.path(), "OLD");
            v.create_entry(&ne("נשאר קריא"), None, None).unwrap();
            v.fail_before_commit = true;
            assert!(v.change_password("OLD", "NEW").is_err());
            // גם באותה הפעלה הכל עדיין עובד
            assert_eq!(v.get_entries().unwrap().len(), 1);
        }
        let mut v = new_vault(dir.path());
        assert!(matches!(v.unlock("NEW"), Err(VaultError::WrongPassword)));
        v.unlock("OLD").unwrap();
        assert_eq!(v.get_entries().unwrap()[0].content, "נשאר קריא");
    }

    #[test]
    fn change_password_creates_a_backup_that_opens_with_the_old_password() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = fresh(dir.path(), "OLD");
        v.create_entry(&ne("בגיבוי"), None, None).unwrap();
        v.change_password("OLD", "NEW").unwrap();

        let backup = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with("journal.v2.before-password-change"))
                    .unwrap_or(false)
            })
            .expect("לא נוצר קובץ גיבוי");

        let mut b = Vault::open_with(&backup, TEST_KDF).unwrap();
        assert!(matches!(b.unlock("NEW"), Err(VaultError::WrongPassword)));
        b.unlock("OLD").unwrap();
        assert_eq!(b.get_entries().unwrap()[0].content, "בגיבוי");
    }

    #[test]
    fn kdf_params_come_from_meta_not_from_the_current_default() {
        let dir = tempfile::tempdir().unwrap();
        {
            let _ = fresh(dir.path(), "pw"); // נוצרה עם TEST_KDF
        }
        // פותחים עם "ברירת מחדל" אחרת — הפתיחה חייבת להמשיך לעבוד
        let other = KdfParams { m_kib: 512, t: 2, p: 1 };
        let mut v = Vault::open_with(&dir.path().join("v.db"), other).unwrap();
        v.unlock("pw").unwrap();

        // ושינוי סיסמה כותב את הפרמטרים החדשים ל-meta
        v.change_password("pw", "pw2").unwrap();
        let stored = get_meta(&v.conn, META_KDF).unwrap().unwrap();
        assert_eq!(KdfParams::from_bytes(&stored).unwrap(), other);
        v.lock();
        v.unlock("pw2").unwrap();
    }

    // ── רשומות ──────────────────────────────────────────────

    #[test]
    fn entries_by_day_are_filtered_and_ordered() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        v.create_entry(&ne("שני"), Some("2024-05-01T10:00:00.000Z"), Some("2024-05-01")).unwrap();
        v.create_entry(&ne("ראשון"), Some("2024-05-01T09:00:00.000Z"), Some("2024-05-01")).unwrap();
        v.create_entry(&ne("אחר"), Some("2024-05-02T09:00:00.000Z"), Some("2024-05-02")).unwrap();

        let day = v.get_entries_by_day("2024-05-01").unwrap();
        let texts: Vec<&str> = day.iter().map(|e| e.content.as_str()).collect();
        assert_eq!(texts, vec!["ראשון", "שני"]);
        assert!(v.get_entries_by_day("2024-05-03").unwrap().is_empty());
        assert!(v.get_entries_by_day("not-a-day").is_err());
    }

    #[test]
    fn equal_timestamps_are_ordered_by_id() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        for t in ["א", "ב", "ג", "ד"] {
            v.create_entry(&ne(t), Some("2024-05-01T10:00:00.000Z"), Some("2024-05-01")).unwrap();
        }
        let texts: Vec<String> =
            v.get_entries_by_day("2024-05-01").unwrap().into_iter().map(|e| e.content).collect();
        assert_eq!(texts, vec!["א", "ב", "ג", "ד"]);
    }

    #[test]
    fn local_day_can_differ_from_the_utc_date() {
        // 00:30 בישראל = 21:30 UTC של היום הקודם — היום המקומי הוא מה שקובע
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let e = v
            .create_entry(&ne("אחרי חצות"), Some("2024-05-01T21:30:00.000Z"), Some("2024-05-02"))
            .unwrap();
        assert_eq!(e.day, "2024-05-02");
        assert_eq!(v.get_entries_by_day("2024-05-02").unwrap().len(), 1);
        assert!(v.get_entries_by_day("2024-05-01").unwrap().is_empty());
    }

    #[test]
    fn timestamps_are_normalized_and_validated() {
        assert_eq!(normalize_ts("2024-03-05T10:20:30Z").unwrap(), "2024-03-05T10:20:30.000Z");
        assert_eq!(normalize_ts("2024-03-05T10:20:30.5Z").unwrap(), "2024-03-05T10:20:30.500Z");
        assert_eq!(normalize_ts("2024-03-05T10:20:30.123456Z").unwrap(), "2024-03-05T10:20:30.123Z");
        for bad in [
            "",
            "garbage",
            "2024-13-05T10:20:30Z",
            "2024-03-32T10:20:30Z",
            "2024-03-05 10:20:30Z",
            "2024-03-05T25:20:30Z",
            "2024-03-05T10:20:30",
            "2024-03-05T10:20:30.Z",
            "2024-03-05T10:20:30.abcZ",
        ] {
            assert!(normalize_ts(bad).is_err(), "'{}' התקבל בטעות", bad);
        }
    }

    #[test]
    fn default_timestamp_matches_js_format_and_day_follows_it() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let e = v.create_entry(&ne("עכשיו"), None, None).unwrap();
        assert_eq!(e.created_at.len(), 24, "{}", e.created_at);
        assert!(e.created_at.ends_with('Z'));
        assert_eq!(e.day, e.created_at[..10]);
        assert_eq!(e.created_at, e.updated_at);
    }

    #[test]
    fn input_validation() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let mut bad = ne("x");
        bad.rating = Some(0);
        assert!(v.create_entry(&bad, None, None).is_err());
        bad.rating = Some(11);
        assert!(v.create_entry(&bad, None, None).is_err());
        bad.rating = Some(10);
        assert!(v.create_entry(&bad, None, None).is_ok());
        bad.rating = Some(1);
        assert!(v.create_entry(&bad, None, None).is_ok());

        assert!(v.create_entry(&ne("x"), None, Some("2024-1-5")).is_err());
        assert!(v.create_entry(&ne("x"), Some("bad"), None).is_err());
    }

    #[test]
    fn update_and_delete_entry() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let e = v
            .create_entry(&full_entry("לפני", Tone::Positive, 9, "א"), Some("2024-01-01T10:00:00.000Z"), Some("2024-01-01"))
            .unwrap();
        std::thread::sleep(Duration::from_millis(5));
        let u = v
            .update_entry(&UpdateEntry { id: e.id, content: "אחרי".into(), tone: None, rating: None, category: None, html: None })
            .unwrap();
        assert_eq!(u.content, "אחרי");
        assert_eq!(u.tone, None);
        assert_eq!(u.rating, None);
        assert_eq!(u.category, None);
        assert_eq!(u.day, "2024-01-01");
        assert_eq!(u.created_at, "2024-01-01T10:00:00.000Z");
        assert!(u.updated_at > u.created_at);

        assert!(matches!(
            v.update_entry(&UpdateEntry { id: 9999, content: "x".into(), tone: None, rating: None, category: None, html: None }),
            Err(VaultError::NotFound)
        ));

        v.delete_entry(e.id).unwrap();
        assert!(matches!(v.get_entry(e.id), Err(VaultError::NotFound)));
    }

    // ── חיפוש ───────────────────────────────────────────────

    fn seeded(dir: &Path) -> Vault {
        let v = fresh(dir, "pw");
        v.create_entry(&full_entry("הלכתי לים עם המשפחה", Tone::Positive, 8, "משפחה"),
            Some("2024-01-10T08:00:00.000Z"), Some("2024-01-10")).unwrap();
        v.create_entry(&full_entry("פגישה קשה בעבודה", Tone::Negative, 3, "עבודה"),
            Some("2024-02-15T08:00:00.000Z"), Some("2024-02-15")).unwrap();
        v.create_entry(&full_entry("ערב רגוע בבית", Tone::Neutral, 6, "בית"),
            Some("2024-03-20T08:00:00.000Z"), Some("2024-03-20")).unwrap();
        v
    }

    #[test]
    fn categories_are_counted_trimmed_and_need_unlock() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = fresh(dir.path(), "pw1234");
        assert!(v.get_categories().unwrap().is_empty());
        for cat in ["תפילה", " תפילה ", "כללי", "  "] {
            v.create_entry(&full_entry("x", Tone::Neutral, 1, cat), None, None).unwrap();
        }
        assert_eq!(v.get_categories().unwrap(),
                   vec![("תפילה".to_string(), 2), ("כללי".to_string(), 1)]);
        v.lock();
        assert!(matches!(v.get_categories(), Err(VaultError::Locked)));
    }

    #[test]
    fn search_filters() {
        let dir = tempfile::tempdir().unwrap();
        let v = seeded(dir.path());
        let count = |p: SearchParams| v.search_entries(&p).unwrap().len();

        assert_eq!(count(SearchParams::default()), 3);
        assert_eq!(count(SearchParams { query: Some("משפחה".into()), ..Default::default() }), 1);
        assert_eq!(count(SearchParams { category: Some("עבוד".into()), ..Default::default() }), 1);
        assert_eq!(count(SearchParams { tone: Some(Tone::Negative), ..Default::default() }), 1);
        assert_eq!(count(SearchParams { date_from: Some("2024-02-01".into()), ..Default::default() }), 2);
        assert_eq!(count(SearchParams { date_to: Some("2024-02-15".into()), ..Default::default() }), 2);
        assert_eq!(count(SearchParams {
            date_from: Some("2024-02-01".into()), date_to: Some("2024-03-31".into()), ..Default::default()
        }), 2);
        // שילוב: תאריך + טון
        assert_eq!(count(SearchParams {
            date_from: Some("2024-02-01".into()), tone: Some(Tone::Positive), ..Default::default()
        }), 0);
        // מחרוזות ריקות מתנהגות כמו "ללא סינון"
        assert_eq!(count(SearchParams {
            query: Some("  ".into()), date_from: Some("".into()), ..Default::default()
        }), 3);
        // תאריך לא תקין → שגיאה, לא התעלמות שקטה
        assert!(v.search_entries(&SearchParams { date_from: Some("oops".into()), ..Default::default() }).is_err());
    }

    #[test]
    fn search_finds_hebrew_text_case_insensitively_for_latin() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        v.create_entry(&ne("Meeting with DAVID"), None, None).unwrap();
        let p = SearchParams { query: Some("david".into()), ..Default::default() };
        assert_eq!(v.search_entries(&p).unwrap().len(), 1);
    }

    #[test]
    fn search_params_accept_camel_and_snake_case_from_the_ui() {
        let camel: SearchParams =
            serde_json::from_str(r#"{"query":null,"dateFrom":"2024-01-01","dateTo":"2024-02-01"}"#).unwrap();
        assert_eq!(camel.date_from.as_deref(), Some("2024-01-01"));
        assert_eq!(camel.date_to.as_deref(), Some("2024-02-01"));
        let snake: SearchParams =
            serde_json::from_str(r#"{"date_from":"2024-01-01","date_to":"2024-02-01"}"#).unwrap();
        assert_eq!(snake.date_from.as_deref(), Some("2024-01-01"));
        let none: SearchParams = serde_json::from_str("{}").unwrap();
        assert!(none.date_from.is_none() && none.tone.is_none());
    }

    // ── פתקים ───────────────────────────────────────────────

    #[test]
    fn notes_crud_and_order() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let n1 = v.create_note(&NewNote { title: "א".into(), content: "1".into(), html: None }).unwrap();
        std::thread::sleep(Duration::from_millis(20));
        let n2 = v.create_note(&NewNote { title: "ב".into(), content: "2".into(), html: None }).unwrap();
        assert_eq!(v.get_notes().unwrap()[0].id, n2.id); // חדש למעלה

        std::thread::sleep(Duration::from_millis(20));
        let up = v.update_note(&UpdateNote { id: n1.id, title: "א2".into(), content: "11".into(), html: None }).unwrap();
        assert_eq!(up.title, "א2");
        // עריכה לא משנה סדר
        assert_eq!(v.get_notes().unwrap()[0].id, n2.id);

        assert!(matches!(
            v.update_note(&UpdateNote { id: 777, title: "".into(), content: "".into(), html: None }),
            Err(VaultError::NotFound)
        ));
        v.delete_note(n1.id).unwrap();
        assert_eq!(v.get_notes().unwrap().len(), 1);
    }

    // ── סדר ידני של פתקים ───────────────────────────────────

    fn note(v: &Vault, title: &str) -> i64 {
        v.create_note(&NewNote { title: title.into(), content: "c".into(), html: None }).unwrap().id
    }
    fn order(v: &Vault) -> Vec<i64> {
        v.get_notes().unwrap().into_iter().map(|n| n.id).collect()
    }

    #[test]
    fn new_notes_go_to_the_top() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let a = note(&v, "א");
        let b = note(&v, "ב");
        let c = note(&v, "ג");
        assert_eq!(order(&v), vec![c, b, a]);
    }

    #[test]
    fn reorder_persists_across_reopen_and_survives_edits() {
        let dir = tempfile::tempdir().unwrap();
        let a;
        let b;
        let c;
        {
            let v = fresh(dir.path(), "pw");
            a = note(&v, "א");
            b = note(&v, "ב");
            c = note(&v, "ג");
            v.reorder_notes(&[a, c, b]).unwrap();
            assert_eq!(order(&v), vec![a, c, b]);

            // עריכה לא מזיזה
            v.update_note(&UpdateNote { id: b, title: "ב2".into(), content: "x".into(), html: None }).unwrap();
            assert_eq!(order(&v), vec![a, c, b]);
        }
        let mut v = new_vault(dir.path());
        v.unlock("pw").unwrap();
        assert_eq!(order(&v), vec![a, c, b]);

        // פתק חדש נכנס לראש גם אחרי סידור ידני
        let d = note(&v, "ד");
        assert_eq!(order(&v), vec![d, a, c, b]);
    }

    #[test]
    fn reorder_rejects_mismatched_lists_and_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let a = note(&v, "א");
        let b = note(&v, "ב");
        let c = note(&v, "ג");
        let before = order(&v);

        assert!(v.reorder_notes(&[a, b]).is_err());            // חסר פתק
        assert!(v.reorder_notes(&[a, b, c, c]).is_err());      // כפול
        assert!(v.reorder_notes(&[a, a, b]).is_err());         // כפול וחסר
        assert!(v.reorder_notes(&[a, b, 9999]).is_err());      // לא קיים
        assert!(v.reorder_notes(&[]).is_err());                // ריק כשיש פתקים
        assert_eq!(order(&v), before);
    }

    #[test]
    fn reorder_after_delete_and_with_no_notes() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        v.reorder_notes(&[]).unwrap();                         // אין פתקים — תקין

        let a = note(&v, "א");
        let b = note(&v, "ב");
        let c = note(&v, "ג");
        v.delete_note(b).unwrap();
        v.reorder_notes(&[a, c]).unwrap();
        assert_eq!(order(&v), vec![a, c]);
        assert!(v.reorder_notes(&[a, b, c]).is_err());         // הפתק שנמחק כבר לא קיים
    }

    #[test]
    fn reorder_requires_unlocked_vault() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = fresh(dir.path(), "pw");
        let a = note(&v, "א");
        v.lock();
        assert!(matches!(v.reorder_notes(&[a]), Err(VaultError::Locked)));
    }

    #[test]
    fn reorder_does_not_break_note_contents() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let a = v.create_note(&NewNote { title: "כותרת א".into(), content: "תוכן א".into(), html: None }).unwrap().id;
        let b = v.create_note(&NewNote { title: "כותרת ב".into(), content: "תוכן ב".into(), html: None }).unwrap().id;
        v.reorder_notes(&[a, b]).unwrap();
        let notes = v.get_notes().unwrap();
        assert_eq!(notes[0].title, "כותרת א");
        assert_eq!(notes[0].content, "תוכן א");
        assert_eq!(notes[1].title, "כותרת ב");
    }

    /// DB שנוצר לפני שהיה סדר ידני (בלי עמודת position) — כמו הקובץ שכבר קיים אצל המשתמש
    #[test]
    fn upgrade_of_an_existing_db_without_position_keeps_the_visible_order() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "
                CREATE TABLE meta (key TEXT PRIMARY KEY, value BLOB NOT NULL);
                CREATE TABLE entries (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload BLOB NOT NULL);
                CREATE TABLE notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload BLOB NOT NULL);
                INSERT INTO notes (id, created_at, updated_at, payload) VALUES
                    (1, '2024-01-01T00:00:00.000Z', '2024-01-05T00:00:00.000Z', x'00'),
                    (2, '2024-01-02T00:00:00.000Z', '2024-01-03T00:00:00.000Z', x'00'),
                    (3, '2024-01-03T00:00:00.000Z', '2024-01-09T00:00:00.000Z', x'00'),
                    (4, '2024-01-04T00:00:00.000Z', '2024-01-09T00:00:00.000Z', x'00');
                ",
            )
            .unwrap();
        }
        // הסדר שהוצג עד היום: עריכה אחרונה למעלה, ובשוויון — המזהה הגבוה למעלה → 4, 3, 1, 2
        let ranks = |v: &Vault| -> Vec<(i64, i64)> {
            let mut stmt = v.conn.prepare("SELECT id, position FROM notes ORDER BY position, id DESC").unwrap();
            let rows: Vec<(i64, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(|r| r.unwrap())
                .collect();
            rows
        };
        {
            let v = Vault::open_with(&path, TEST_KDF).unwrap();
            assert_eq!(ranks(&v), vec![(4, 1), (3, 2), (1, 3), (2, 4)]);
        }
        {
            // פתיחה חוזרת לא מדרגת מחדש
            let v = Vault::open_with(&path, TEST_KDF).unwrap();
            v.conn.execute("UPDATE notes SET position = 10 WHERE id = 2", []).unwrap();
        }
        let v = Vault::open_with(&path, TEST_KDF).unwrap();
        assert_eq!(ranks(&v).last().unwrap(), &(2, 10));
    }

    // ── טקסט מעוצב (html) ───────────────────────────────────

    #[test]
    fn html_roundtrips_for_entries_and_notes_and_survives_reopen() {
        let dir = tempfile::tempdir().unwrap();
        {
            let v = fresh(dir.path(), "pw");
            let mut e = ne("היום הלכתי לים");
            e.html = Some("<div>היום <b>הלכתי</b> לים</div>".into());
            let created = v.create_entry(&e, None, None).unwrap();
            assert_eq!(created.html.as_deref(), Some("<div>היום <b>הלכתי</b> לים</div>"));

            let n = v
                .create_note(&NewNote {
                    title: "כותרת".into(),
                    content: "• א\n• ב".into(),
                    html: Some("<ul><li>א</li><li><b>ב</b></li></ul>".into()),
                })
                .unwrap();
            assert!(n.html.as_deref().unwrap().contains("<ul>"));
        }
        let mut v = new_vault(dir.path());
        v.unlock("pw").unwrap();
        let e = &v.get_entries().unwrap()[0];
        assert_eq!(e.content, "היום הלכתי לים");
        assert_eq!(e.html.as_deref(), Some("<div>היום <b>הלכתי</b> לים</div>"));
        assert_eq!(v.get_notes().unwrap()[0].html.as_deref(), Some("<ul><li>א</li><li><b>ב</b></li></ul>"));
    }

    #[test]
    fn update_can_add_and_remove_html() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let e = v.create_entry(&ne("פשוט"), None, None).unwrap();
        assert_eq!(e.html, None);
        let u = v
            .update_entry(&UpdateEntry {
                id: e.id, content: "מודגש".into(), html: Some("<div><b>מודגש</b></div>".into()),
                tone: None, rating: None, category: None,
            })
            .unwrap();
        assert_eq!(u.html.as_deref(), Some("<div><b>מודגש</b></div>"));
        let u = v
            .update_entry(&UpdateEntry {
                id: e.id, content: "שוב פשוט".into(), html: None, tone: None, rating: None, category: None,
            })
            .unwrap();
        assert_eq!(u.html, None);
    }

    /// חיפוש עובד על הטקסט הרגיל (content) בלבד — סימוני העיצוב לא משבשים אותו
    #[test]
    fn search_uses_plain_text_not_markup() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let mut e = ne("היום הלכתי לים");
        e.html = Some("<div>היום <b>הלכתי</b> לים</div>".into());
        v.create_entry(&e, None, None).unwrap();

        let q = |s: &str| {
            v.search_entries(&SearchParams { query: Some(s.into()), ..Default::default() }).unwrap().len()
        };
        assert_eq!(q("הלכתי לים"), 1, "טקסט שנמצא בתוך הדגשה חייב להימצא");
        assert_eq!(q("<b>"), 0, "תגיות העיצוב לא נחשבות טקסט");
        assert_eq!(q("div"), 0);
    }

    /// רשומות שנשמרו לפני שהיה html (payload בלי השדה) חייבות להמשיך להיפתח
    #[test]
    fn legacy_payloads_without_html_still_open() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let key = v.key().unwrap();
        let entry_blob = seal(
            key,
            Purpose::Entry,
            &serde_json::json!({ "content": "ישן", "tone": "positive", "rating": 4, "category": null }),
        )
        .unwrap();
        let note_blob = seal(
            key,
            Purpose::Note,
            &serde_json::json!({ "title": "פתק ישן", "content": "תוכן ישן" }),
        )
        .unwrap();
        v.conn
            .execute(
                "INSERT INTO entries (day, created_at, updated_at, payload) VALUES ('2024-01-01', '2024-01-01T10:00:00.000Z', '2024-01-01T10:00:00.000Z', ?1)",
                params![entry_blob],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO notes (created_at, updated_at, position, payload) VALUES ('2024-01-01T10:00:00.000Z', '2024-01-01T10:00:00.000Z', 1, ?1)",
                params![note_blob],
            )
            .unwrap();

        let e = &v.get_entries().unwrap()[0];
        assert_eq!(e.content, "ישן");
        assert_eq!(e.html, None);
        assert_eq!(e.tone, Some(Tone::Positive));
        let n = &v.get_notes().unwrap()[0];
        assert_eq!((n.title.as_str(), n.content.as_str(), n.html.clone()), ("פתק ישן", "תוכן ישן", None));
    }

    #[test]
    fn oversized_html_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        let mut e = ne("x");
        e.html = Some("a".repeat(MAX_HTML_LEN + 1));
        assert!(matches!(v.create_entry(&e, None, None), Err(VaultError::InvalidInput(_))));
        assert!(matches!(
            v.create_note(&NewNote { title: "t".into(), content: "c".into(), html: Some("a".repeat(MAX_HTML_LEN + 1)) }),
            Err(VaultError::InvalidInput(_))
        ));
        e.html = Some("a".repeat(MAX_HTML_LEN));
        assert!(v.create_entry(&e, None, None).is_ok());
    }

    #[test]
    fn html_never_appears_in_clear_in_the_database_file() {
        let dir = tempfile::tempdir().unwrap();
        {
            let v = fresh(dir.path(), "pw");
            let mut e = ne("טקסט");
            e.html = Some("<div><b>סוד-מעוצב-ייחודי</b></div>".into());
            v.create_entry(&e, None, None).unwrap();
            v.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
        }
        let mut bytes = std::fs::read(dir.path().join("v.db")).unwrap();
        if let Ok(wal) = std::fs::read(dir.path().join("v.db-wal")) {
            bytes.extend(wal);
        }
        let needle = "סוד-מעוצב-ייחודי".as_bytes();
        assert!(!bytes.windows(needle.len()).any(|w| w == needle));
    }

    // ── תקציב מהירות ────────────────────────────────────────
    // ספים נדיבים בכוונה: מכונות CI משותפות ובנייה לא-מותאמת של הקוד שלנו.
    // המטרה — לתפוס רגרסיה של סדרי גודל, לא לשפוט אלפיות שנייה.

    fn bulk_insert(v: &Vault, n: usize) {
        let key = v.key().unwrap();
        let tx = v.conn.unchecked_transaction().unwrap();
        {
            let mut stmt = tx
                .prepare("INSERT INTO entries (day, created_at, updated_at, payload) VALUES (?1, ?2, ?2, ?3)")
                .unwrap();
            for i in 0..n {
                let day = format!("{}-{:02}-{:02}", 2000 + i / 336, 1 + (i / 28) % 12, 1 + i % 28);
                let created = format!("{}T12:00:{:02}.000Z", day, i % 60);
                let payload = seal(
                    key,
                    Purpose::Entry,
                    &EntryPayload {
                        content: format!("רשומה מספר {} עם טקסט כלשהו לבדיקת ביצועים של החיפוש", i),
                        html: None,
                        tone: Some(Tone::Neutral),
                        rating: Some(5),
                        category: Some("בדיקה".into()),
                    },
                )
                .unwrap();
                stmt.execute(params![day, created, payload]).unwrap();
            }
        }
        tx.commit().unwrap();
    }

    #[test]
    fn performance_budget_with_20000_entries() {
        let dir = tempfile::tempdir().unwrap();
        let v = fresh(dir.path(), "pw");
        bulk_insert(&v, 20_000);

        // חיפוש מלא על כל הרשומות
        let start = Instant::now();
        let hits = v
            .search_entries(&SearchParams { query: Some("מספר 12345 ".into()), ..Default::default() })
            .unwrap();
        let search_ms = start.elapsed().as_millis();
        println!("search over 20000 entries = {} ms", search_ms);
        assert_eq!(hits.len(), 1);
        assert!(search_ms < 3000, "חיפוש ב-20,000 רשומות לקח {} ms", search_ms);

        // טעינת יום בודד — לא תלויה בגודל היומן
        let start = Instant::now();
        let day = v.get_entries_by_day("2000-01-01").unwrap();
        let day_ms = start.elapsed().as_millis();
        println!("single day load = {} ms", day_ms);
        assert_eq!(day.len(), 1);
        assert!(day_ms < 300, "טעינת יום בודד לקחה {} ms", day_ms);
    }
}
