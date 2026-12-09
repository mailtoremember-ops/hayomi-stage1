// crypto.rs v4
// שכבת ההצפנה — גרסה 2 של הפורמט
//
//  • Argon2id (פרמטרים מוצמדים במפורש ונשמרים ב-meta) → מפתח עוטף (KEK)
//  • מפתח ראשי אקראי (32 בייט) מצפין את כל הנתונים; ה-KEK עוטף רק אותו
//  • AES-256-GCM, blob בינארי:  [גרסה 1B][nonce 12B][ciphertext + tag 16B]
//  • הפרדת הקשרים (Purpose) דרך AAD — אי אפשר להחליף blob של פתק ברשומה
//
// חשוב: הערכים כאן הם חלק מהפורמט הנשמר בדיסק. שינוי של קבוע (אורך nonce,
// מחרוזות ה-AAD, גרסת ה-blob) שובר פענוח של כל מה שנשמר עד היום.

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::{
    aead::{Aead, KeyInit, OsRng, Payload},
    Aes256Gcm, Key, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use thiserror::Error;
use zeroize::Zeroize;

// ── שגיאות ─────────────────────────────────────────────────

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("שגיאת הצפנה")]
    EncryptionFailed,
    #[error("שגיאת פענוח — מפתח שגוי או נתונים פגומים")]
    DecryptionFailed,
    #[error("שגיאת גזירת מפתח")]
    KeyDerivationFailed,
    #[error("נתונים לא תקינים: {0}")]
    InvalidData(String),
}

// ── קבועי פורמט (לא לשנות!) ────────────────────────────────

pub const BLOB_VERSION: u8 = 1;
pub const NONCE_LEN: usize = 12;
pub const TAG_LEN: usize = 16;
pub const KEY_LEN: usize = 32;
pub const SALT_LEN: usize = 32;
const MIN_BLOB_LEN: usize = 1 + NONCE_LEN + TAG_LEN;

// ── מפתח בזיכרון ───────────────────────────────────────────

/// מפתח של 32 בייט. נמחק מהזיכרון בעת השחרור. אין Clone בכוונה.
pub struct Key32(pub(crate) [u8; KEY_LEN]);

impl Key32 {
    pub fn from_slice(bytes: &[u8]) -> Result<Self, CryptoError> {
        if bytes.len() != KEY_LEN {
            return Err(CryptoError::InvalidData("אורך מפתח שגוי".into()));
        }
        let mut k = [0u8; KEY_LEN];
        k.copy_from_slice(bytes);
        Ok(Key32(k))
    }
}

impl Drop for Key32 {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl std::fmt::Debug for Key32 {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Key32(***)")
    }
}

pub fn generate_master_key() -> Key32 {
    let mut k = [0u8; KEY_LEN];
    OsRng.fill_bytes(&mut k);
    let key = Key32(k);
    k.zeroize();
    key
}

pub fn generate_salt() -> [u8; SALT_LEN] {
    let mut salt = [0u8; SALT_LEN];
    OsRng.fill_bytes(&mut salt);
    salt
}

// ── הקשר השימוש (מפריד בין סוגי blob) ──────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    Entry,
    Note,
    Wrap,
}

impl Purpose {
    fn tag(&self) -> &'static [u8] {
        match self {
            Purpose::Entry => b"hadaf-hayomi/entry",
            Purpose::Note => b"hadaf-hayomi/note",
            Purpose::Wrap => b"hadaf-hayomi/wrap",
        }
    }
}

/// AAD = תגית ההקשר + בית הגרסה
fn aad_for(purpose: Purpose, version: u8) -> Vec<u8> {
    let mut aad = purpose.tag().to_vec();
    aad.push(version);
    aad
}

// ── פרמטרי KDF ─────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdfParams {
    /// זיכרון ב-KiB
    pub m_kib: u32,
    /// מספר איטרציות
    pub t: u32,
    /// מקביליות (lanes)
    pub p: u32,
}

impl KdfParams {
    /// ברירת המחדל להפצה: 32MB, 3 איטרציות, thread אחד
    pub const DEFAULT: KdfParams = KdfParams { m_kib: 32 * 1024, t: 3, p: 1 };

    /// בדיקת שפיות — מגן מפני ערכים מוזרים ב-meta (למשל קובץ פגום)
    pub fn validate(&self) -> Result<(), CryptoError> {
        let ok = self.p >= 1
            && self.p <= 16
            && self.t >= 1
            && self.t <= 64
            && self.m_kib >= 8 * self.p
            && self.m_kib <= 1024 * 1024; // עד 1GiB
        if ok {
            Ok(())
        } else {
            Err(CryptoError::InvalidData("פרמטרי KDF לא תקינים".into()))
        }
    }

    pub fn to_bytes(&self) -> [u8; 12] {
        let mut out = [0u8; 12];
        out[0..4].copy_from_slice(&self.m_kib.to_le_bytes());
        out[4..8].copy_from_slice(&self.t.to_le_bytes());
        out[8..12].copy_from_slice(&self.p.to_le_bytes());
        out
    }

    pub fn from_bytes(b: &[u8]) -> Result<Self, CryptoError> {
        if b.len() != 12 {
            return Err(CryptoError::InvalidData("אורך פרמטרי KDF שגוי".into()));
        }
        let rd = |i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        let params = KdfParams { m_kib: rd(0), t: rd(4), p: rd(8) };
        params.validate()?;
        Ok(params)
    }
}

// ── גזירת מפתח ─────────────────────────────────────────────

/// גוזר מפתח עוטף (KEK) מסיסמה, salt ופרמטרים — Argon2id גרסה 0x13.
/// ה-salt הוא הבתים הגולמיים (32), ללא המרה ל-base64.
pub fn derive_kek(password: &str, salt: &[u8], kdf: &KdfParams) -> Result<Key32, CryptoError> {
    kdf.validate()?;
    if salt.len() < 16 {
        return Err(CryptoError::InvalidData("salt קצר מדי".into()));
    }
    let params = Params::new(kdf.m_kib, kdf.t, kdf.p, Some(KEY_LEN))
        .map_err(|_| CryptoError::KeyDerivationFailed)?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);

    let mut out = [0u8; KEY_LEN];
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .map_err(|_| CryptoError::KeyDerivationFailed)?;

    let key = Key32(out);
    out.zeroize();
    Ok(key)
}

// ── הצפנה ופענוח ───────────────────────────────────────────

pub fn encrypt(plain: &[u8], key: &Key32, purpose: Purpose) -> Result<Vec<u8>, CryptoError> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key.0));

    let mut nonce_bytes = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let aad = aad_for(purpose, BLOB_VERSION);
    let ciphertext = cipher
        .encrypt(nonce, Payload { msg: plain, aad: &aad })
        .map_err(|_| CryptoError::EncryptionFailed)?;

    let mut out = Vec::with_capacity(1 + NONCE_LEN + ciphertext.len());
    out.push(BLOB_VERSION);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn decrypt(blob: &[u8], key: &Key32, purpose: Purpose) -> Result<Vec<u8>, CryptoError> {
    if blob.len() < MIN_BLOB_LEN {
        return Err(CryptoError::InvalidData("נתונים קצרים מדי".into()));
    }
    let version = blob[0];
    if version != BLOB_VERSION {
        return Err(CryptoError::InvalidData("גרסת פורמט לא נתמכת".into()));
    }
    let nonce = Nonce::from_slice(&blob[1..1 + NONCE_LEN]);
    let ciphertext = &blob[1 + NONCE_LEN..];

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key.0));
    let aad = aad_for(purpose, version);
    cipher
        .decrypt(nonce, Payload { msg: ciphertext, aad: &aad })
        .map_err(|_| CryptoError::DecryptionFailed)
}

// ── בדיקות ─────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    /// פרמטרים קלים — רק לבדיקות שאינן בודקות את הפרמטרים עצמם
    const FAST: KdfParams = KdfParams { m_kib: 256, t: 1, p: 1 };

    fn some_key() -> Key32 {
        generate_master_key()
    }

    #[test]
    fn roundtrip_hebrew_and_emoji() {
        let key = some_key();
        let original = "זהו טקסט בדיקה בעברית 🔐";
        let blob = encrypt(original.as_bytes(), &key, Purpose::Entry).unwrap();
        let plain = decrypt(&blob, &key, Purpose::Entry).unwrap();
        assert_eq!(plain, original.as_bytes());
    }

    #[test]
    fn blob_layout_is_version_nonce_ciphertext() {
        let key = some_key();
        let blob = encrypt(b"abc", &key, Purpose::Note).unwrap();
        assert_eq!(blob[0], BLOB_VERSION);
        assert_eq!(blob.len(), 1 + NONCE_LEN + 3 + TAG_LEN);
    }

    #[test]
    fn empty_plaintext_roundtrip() {
        let key = some_key();
        let blob = encrypt(b"", &key, Purpose::Entry).unwrap();
        assert_eq!(decrypt(&blob, &key, Purpose::Entry).unwrap(), b"");
    }

    #[test]
    fn wrong_key_fails() {
        let k1 = some_key();
        let k2 = some_key();
        let blob = encrypt(b"secret", &k1, Purpose::Entry).unwrap();
        assert!(decrypt(&blob, &k2, Purpose::Entry).is_err());
    }

    #[test]
    fn wrong_purpose_fails() {
        let key = some_key();
        let blob = encrypt(b"secret", &key, Purpose::Note).unwrap();
        assert!(decrypt(&blob, &key, Purpose::Entry).is_err());
        assert!(decrypt(&blob, &key, Purpose::Wrap).is_err());
        assert!(decrypt(&blob, &key, Purpose::Note).is_ok());
    }

    #[test]
    fn tampering_any_single_byte_is_detected() {
        let key = some_key();
        let blob = encrypt("בדיקת חבלה".as_bytes(), &key, Purpose::Entry).unwrap();
        for i in 0..blob.len() {
            let mut bad = blob.clone();
            bad[i] ^= 0x01;
            assert!(
                decrypt(&bad, &key, Purpose::Entry).is_err(),
                "שינוי בבייט {} לא זוהה",
                i
            );
        }
    }

    #[test]
    fn truncated_blob_is_rejected() {
        let key = some_key();
        let blob = encrypt(b"abcdef", &key, Purpose::Entry).unwrap();
        assert!(decrypt(&blob[..blob.len() - 1], &key, Purpose::Entry).is_err());
        assert!(decrypt(&blob[..10], &key, Purpose::Entry).is_err());
        assert!(decrypt(&[], &key, Purpose::Entry).is_err());
    }

    #[test]
    fn same_plaintext_gives_different_blobs() {
        let key = some_key();
        let a = encrypt(b"hello", &key, Purpose::Entry).unwrap();
        let b = encrypt(b"hello", &key, Purpose::Entry).unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn kdf_is_deterministic_and_salt_sensitive() {
        let salt1 = generate_salt();
        let salt2 = generate_salt();
        let a = derive_kek("abc123", &salt1, &FAST).unwrap();
        let b = derive_kek("abc123", &salt1, &FAST).unwrap();
        let c = derive_kek("abc123", &salt2, &FAST).unwrap();
        let d = derive_kek("abc124", &salt1, &FAST).unwrap();
        assert!(a.0 == b.0);
        assert!(a.0 != c.0);
        assert!(a.0 != d.0);
    }

    #[test]
    fn kdf_params_roundtrip_and_validation() {
        let bytes = KdfParams::DEFAULT.to_bytes();
        assert_eq!(KdfParams::from_bytes(&bytes).unwrap(), KdfParams::DEFAULT);
        assert!(KdfParams::from_bytes(&bytes[..11]).is_err());

        // ערכים מסוכנים/שגויים נדחים
        assert!(KdfParams { m_kib: 4, t: 1, p: 1 }.validate().is_err());
        assert!(KdfParams { m_kib: 256, t: 0, p: 1 }.validate().is_err());
        assert!(KdfParams { m_kib: 256, t: 1, p: 0 }.validate().is_err());
        assert!(KdfParams { m_kib: u32::MAX, t: 1, p: 1 }.validate().is_err());
    }

    #[test]
    fn short_salt_is_rejected() {
        assert!(derive_kek("x", &[0u8; 8], &FAST).is_err());
    }

    #[test]
    fn default_params_are_the_planned_ones() {
        // אם מישהו משנה את ברירת המחדל — הבדיקה הזו תזכיר שזה נוגע רק
        // לכספות חדשות (הקיימות שומרות פרמטרים משלהן ב-meta)
        assert_eq!(KdfParams::DEFAULT, KdfParams { m_kib: 32768, t: 3, p: 1 });
    }

    /// וקטור זהב: מצמיד את התוצאה של גזירת המפתח לגרסת ה-crate.
    /// בהרצה הראשונה GOLDEN_HEX ריק — הבדיקה רק מדפיסה את הערך.
    /// אחרי ההרצה הראשונה מעתיקים את השורה GOLDEN_KDF=... מהלוג לקבוע למטה.
    /// מאותו רגע, כל שינוי בהתנהגות Argon2 (עדכון crate) ייכשל כאן — ולא בנתונים של המשתמש.
    const GOLDEN_HEX: &str = "";

    #[test]
    fn kdf_golden_vector() {
        let salt = [7u8; SALT_LEN];
        let key = derive_kek("סיסמה-לבדיקה", &salt, &KdfParams::DEFAULT).unwrap();
        let got = hex::encode(key.0);
        println!("GOLDEN_KDF={}", got);
        if !GOLDEN_HEX.is_empty() {
            assert_eq!(got, GOLDEN_HEX);
        }
    }

    #[test]
    fn default_kdf_stays_within_time_budget() {
        // סף נדיב בכוונה (מכונות CI משותפות). בהפצה בפועל זה מאות מילישניות.
        let salt = generate_salt();
        let start = std::time::Instant::now();
        derive_kek("סיסמה", &salt, &KdfParams::DEFAULT).unwrap();
        let ms = start.elapsed().as_millis();
        println!("derive_kek(DEFAULT) = {} ms", ms);
        assert!(ms < 5000, "גזירת מפתח לקחה {} ms", ms);
    }
}
