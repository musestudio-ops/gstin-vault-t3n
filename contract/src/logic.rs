//! Pure logic for the GSTIN vault: GSTIN format + mod-36 checksum
//! validation, caller rules and the yes/no checks. Nothing here touches
//! the host, so it all runs under `cargo test`.
//!
//! Privacy contract: a GSTIN embeds the holder's PAN (chars 3-12), a
//! sensitive Indian tax identifier. This module never returns the PAN or
//! any substring of it. `check` answers only booleans; `validate`
//! returns booleans plus non-identifying derived classes (state code,
//! PAN holder *type*). Error messages name the failed check, never the
//! value.

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;

use serde::{Deserialize, Serialize};

pub const VAULT_MAP_TAIL: &str = "gstin_vault";

/// What a business stores about itself: its GSTIN, nothing else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GstinRecord {
    pub gstin: String,
}

/// Each rule is a question. Only the rules present are answered. The flag
/// rules accept only `true`: leave a rule out rather than send `false`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    /// Stored GSTIN passes format + mod-36 checksum.
    pub checksum_valid: Option<bool>,
    /// Two-digit GST state code is in the list, e.g. ["27","29"].
    pub state_in: Option<Vec<String>>,
    /// PAN holder class is in the list: individual, company, firm,
    /// huf, trust, government, local_authority, association, other.
    pub pan_holder_type_in: Option<Vec<String>>,
    /// Entity code (char 13) is '1' — the PAN's primary registration.
    pub is_primary_entity: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RulesInput {
    pub rules: Rules,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ValidateInput {
    pub gstin: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    InvalidInput(String),
    DelegatedNotAllowed,
    MissingCaller,
    NoRecord,
    CorruptRecord,
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            VaultError::InvalidInput(msg) => write!(f, "invalid input: {msg}"),
            VaultError::DelegatedNotAllowed => {
                write!(f, "delegated calls may not store or delete records")
            }
            VaultError::MissingCaller => write!(f, "no calling user DID"),
            VaultError::NoRecord => write!(f, "no record stored for this caller"),
            VaultError::CorruptRecord => write!(f, "stored record is unreadable"),
        }
    }
}

/// Key for store/forget: the caller themself, never a delegated agent.
pub fn self_only_key(caller: Option<&[u8]>, is_delegated: bool) -> Result<String, VaultError> {
    if is_delegated {
        return Err(VaultError::DelegatedNotAllowed);
    }
    subject_key(caller)
}

/// Key for check: the calling user (the customer who granted the agent).
pub fn subject_key(caller: Option<&[u8]>) -> Result<String, VaultError> {
    let did = caller.ok_or(VaultError::MissingCaller)?;
    Ok(hex::encode(did))
}

pub fn parse_record(bytes: &[u8]) -> Result<GstinRecord, VaultError> {
    let record: GstinRecord = serde_json::from_slice(bytes)
        .map_err(|_| VaultError::InvalidInput("record is not valid JSON".to_string()))?;
    validate_gstin(&record.gstin).map_err(|e| VaultError::InvalidInput(e.to_string()))?;
    Ok(record)
}

pub fn parse_rules(bytes: &[u8]) -> Result<Rules, VaultError> {
    let input: RulesInput = serde_json::from_slice(bytes)
        .map_err(|_| VaultError::InvalidInput("rules are not valid JSON".to_string()))?;
    if input.rules.checksum_valid == Some(false) || input.rules.is_primary_entity == Some(false) {
        return Err(VaultError::InvalidInput(
            "flag rules accept only true; omit the rule instead".to_string(),
        ));
    }
    Ok(input.rules)
}

pub fn parse_validate(bytes: &[u8]) -> Result<String, VaultError> {
    let input: ValidateInput = serde_json::from_slice(bytes)
        .map_err(|_| VaultError::InvalidInput("input is not valid JSON".to_string()))?;
    Ok(input.gstin)
}

/// Derived, non-identifying facts about a GSTIN. Deliberately contains
/// no PAN and no PAN substring.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GstinFacts {
    pub state_code: String,
    pub pan_holder_type: &'static str,
    pub is_primary_entity: bool,
    pub checksum_valid: bool,
}

const B36: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

fn b36_val(c: u8) -> Option<u32> {
    B36.iter().position(|&x| x == c).map(|p| p as u32)
}

/// Mod-36 checksum over the first 14 chars (GSTN algorithm).
pub fn checksum_ok(gstin: &[u8]) -> bool {
    if gstin.len() != 15 {
        return false;
    }
    let mut factor = 1u32;
    let mut sum = 0u32;
    for &c in &gstin[..14] {
        let v = match b36_val(c) {
            Some(v) => v,
            None => return false,
        };
        let add = factor * v;
        sum += add / 36 + add % 36;
        factor = if factor == 1 { 2 } else { 1 };
    }
    let check = (36 - (sum % 36)) % 36;
    b36_val(gstin[14]) == Some(check)
}

fn holder_type(pan_char4: u8) -> &'static str {
    match pan_char4 {
        b'P' => "individual",
        b'C' => "company",
        b'F' => "firm",
        b'H' => "huf",
        b'T' => "trust",
        b'G' => "government",
        b'L' => "local_authority",
        b'A' => "association",
        _ => "other",
    }
}

fn valid_state(code: &str) -> bool {
    matches!(code.parse::<u32>(), Ok(1..=38) | Ok(97) | Ok(99))
}

/// Full structural validation. On success returns derived facts only.
/// Error strings name the failed check, never echo the value.
pub fn validate_gstin(raw: &str) -> Result<GstinFacts, &'static str> {
    let g = raw.trim().to_uppercase();
    let b = g.as_bytes();
    if b.len() != 15 {
        return Err("gstin must be 15 characters");
    }
    if !b[0].is_ascii_digit() || !b[1].is_ascii_digit() {
        return Err("state code must be two digits");
    }
    let state_code = &g[..2];
    if !valid_state(state_code) {
        return Err("unknown state code");
    }
    // PAN block: 5 letters, 4 digits, 1 letter.
    let pan = &b[2..12];
    if !pan[..5].iter().all(|c| c.is_ascii_uppercase())
        || !pan[5..9].iter().all(|c| c.is_ascii_digit())
        || !pan[9].is_ascii_uppercase()
    {
        return Err("embedded PAN block has invalid structure");
    }
    if b36_val(b[12]).is_none() || b[12] == b'0' {
        return Err("entity code invalid");
    }
    if b[13] != b'Z' {
        return Err("char 14 must be Z");
    }
    if b36_val(b[14]).is_none() {
        return Err("checksum char invalid");
    }
    Ok(GstinFacts {
        state_code: state_code.to_string(),
        pan_holder_type: holder_type(pan[3]),
        is_primary_entity: b[12] == b'1',
        checksum_valid: checksum_ok(b),
    })
}

/// Stateless screening answer: booleans + derived classes, never the PAN.
pub fn validate_answer(raw: &str) -> serde_json::Value {
    match validate_gstin(raw) {
        Ok(f) => serde_json::json!({
            "format_valid": true,
            "checksum_valid": f.checksum_valid,
            "state_code": f.state_code,
            "pan_holder_type": f.pan_holder_type,
            "is_primary_entity": f.is_primary_entity,
        }),
        Err(reason) => serde_json::json!({
            "format_valid": false,
            "checksum_valid": false,
            "reason": reason,
        }),
    }
}

/// Answer the rules asked about a stored record. Booleans only.
pub fn evaluate(record: &GstinRecord, rules: &Rules) -> Result<BTreeMap<String, bool>, VaultError> {
    let facts = validate_gstin(&record.gstin)
        .map_err(|e| VaultError::InvalidInput(e.to_string()))?;
    let mut answers = BTreeMap::new();
    if rules.checksum_valid.is_some() {
        answers.insert("checksum_valid".to_string(), facts.checksum_valid);
    }
    if let Some(states) = &rules.state_in {
        answers.insert(
            "state_in".to_string(),
            states.iter().any(|s| s == &facts.state_code),
        );
    }
    if let Some(types) = &rules.pan_holder_type_in {
        answers.insert(
            "pan_holder_type_in".to_string(),
            types.iter().any(|t| t == facts.pan_holder_type),
        );
    }
    if rules.is_primary_entity.is_some() {
        answers.insert("is_primary_entity".to_string(), facts.is_primary_entity);
    }
    Ok(answers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::format;

    // Public example GSTIN from GSTN documentation samples.
    const GOOD: &str = "27AAPFU0939F1ZV";

    #[test]
    fn known_good_gstin() {
        let f = validate_gstin(GOOD).unwrap();
        assert_eq!(f.state_code, "27");
        assert_eq!(f.pan_holder_type, "firm");
        assert!(f.is_primary_entity);
        assert!(f.checksum_valid);
    }

    #[test]
    fn bad_checksum_detected() {
        let f = validate_gstin("27AAPFU0939F1Z0").unwrap();
        assert!(!f.checksum_valid);
    }

    #[test]
    fn rejects_short_and_bad_pan() {
        assert!(validate_gstin("27AAPFU0939F1Z").is_err());
        assert!(validate_gstin("27A1PFU0939F1ZV").is_err());
        assert!(validate_gstin("99AAPFU0939F1ZV").is_ok()); // 99 = Centre jurisdiction
        assert!(validate_gstin("40AAPFU0939F1ZV").is_err());
    }

    #[test]
    fn answers_never_contain_pan() {
        let record = GstinRecord { gstin: GOOD.to_string() };
        let rules = Rules {
            checksum_valid: Some(true),
            state_in: Some(vec!["27".to_string()]),
            pan_holder_type_in: Some(vec!["firm".to_string()]),
            is_primary_entity: Some(true),
        };
        let answers = evaluate(&record, &rules).unwrap();
        assert!(answers.values().all(|v| *v));
        let rendered = format!("{:?}", answers);
        assert!(!rendered.contains("AAPFU0939F"));
        let v = validate_answer(GOOD).to_string();
        assert!(!v.contains("AAPFU0939F"));
    }

    #[test]
    fn delegated_cannot_store() {
        assert_eq!(self_only_key(Some(b"did"), true), Err(VaultError::DelegatedNotAllowed));
        assert!(self_only_key(Some(b"did"), false).is_ok());
        assert_eq!(subject_key(None), Err(VaultError::MissingCaller));
    }
}
