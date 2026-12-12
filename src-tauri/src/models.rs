// models.rs v5
// מבני הנתונים. מה שנשמר מוצפן (payload) נפרד ממה שמוחזר לממשק.

use serde::{Deserialize, Serialize};

// ── טון רגשי ────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Positive,
    Neutral,
    Negative,
}

// ── רשומת יומן ──────────────────────────────────────────────

/// מה שמוחזר לממשק
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: i64,
    /// היום המקומי של הרשומה (YYYY-MM-DD) — שדה גלוי עם אינדקס
    pub day: String,
    /// טקסט רגיל (משמש לחיפוש, ולתצוגה כשאין html)
    pub content: String,
    /// HTML מנוקה (הדגשה בלבד) או null כשאין עיצוב
    pub html: Option<String>,
    pub tone: Option<Tone>,
    pub rating: Option<i64>, // 1–10
    pub category: Option<String>,
    /// UTC, תמיד בפורמט YYYY-MM-DDTHH:MM:SS.mmmZ
    pub created_at: String,
    pub updated_at: String,
}

/// מה שנשמר מוצפן בעמודת payload של רשומה.
/// שדות חדשים בעתיד חייבים לקבל #[serde(default)] כדי לא לשבור קריאה של ישנים.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntryPayload {
    pub content: String,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub tone: Option<Tone>,
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub category: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct NewEntry {
    pub content: String,
    #[serde(default)]
    pub html: Option<String>,
    pub tone: Option<Tone>,
    pub rating: Option<i64>,
    pub category: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateEntry {
    pub id: i64,
    pub content: String,
    #[serde(default)]
    pub html: Option<String>,
    pub tone: Option<Tone>,
    pub rating: Option<i64>,
    pub category: Option<String>,
}

/// פרמטרי חיפוש. camelCase מהממשק (dateFrom/dateTo); גם date_from/date_to מתקבלים.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchParams {
    pub query: Option<String>,    // חיפוש בתוכן (מכיל)
    pub category: Option<String>, // חיפוש בקטגוריה (מכיל)
    pub tone: Option<Tone>,       // התאמה מדויקת
    #[serde(alias = "date_from")]
    pub date_from: Option<String>, // YYYY-MM-DD (יום מקומי), כולל
    #[serde(alias = "date_to")]
    pub date_to: Option<String>, // YYYY-MM-DD (יום מקומי), כולל
}

// ── פתק ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub id: i64,
    pub title: String,
    pub content: String,
    pub html: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotePayload {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub html: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct NewNote {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub html: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateNote {
    pub id: i64,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub html: Option<String>,
}

// ── תשובות כלליות ────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct DeleteResult {
    pub success: bool,
}

#[derive(Debug, Serialize)]
pub struct UnlockResult {
    pub success: bool,
}
