use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{Connection, Row};
use tokio::sync::Mutex as AsyncMutex;
use tauri::path::BaseDirectory;
use tauri::{Manager, RunEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const AI_ENGINE_BINARY: &str = "zoe-engine-bin-aarch64-apple-darwin";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const AI_ENGINE_BINARY: &str = "zoe-engine-bin-x86_64-apple-darwin";
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const AI_ENGINE_BINARY: &str = "zoe-engine-bin-x86_64-pc-windows-msvc.exe";
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "macos", target_arch = "x86_64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
const AI_ENGINE_BINARY: &str = "zoe-engine-bin";

const AI_WS_PORT: &str = "17893";
static BIBLE_DB_INSTALL_LOCK: Mutex<()> = Mutex::new(());
static ENGINE_SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

struct SidecarState {
    child: Mutex<Option<CommandChild>>,
}

fn bible_source_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(resource) = app
        .path()
        .resolve("resources/bible.db", BaseDirectory::Resource)
    {
        if resource.exists() {
            return Ok(resource);
        }
    }

    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("bible.db");

    if dev_path.exists() {
        return Ok(dev_path);
    }

    Err("Could not locate resources/bible.db".to_string())
}

fn copy_bible_database(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let _guard = BIBLE_DB_INSTALL_LOCK
        .lock()
        .map_err(|_| "Bible database install lock is poisoned".to_string())?;

    let source = bible_source_path(app)?;
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Could not resolve app config directory: {error}"))?;

    std::fs::create_dir_all(&config_dir)
        .map_err(|error| format!("Could not create app config directory: {error}"))?;

    let destination = config_dir.join("bible.db");

    // Install the bundled database when it is new or has changed.  This keeps
    // an existing app config copy when the resource is unchanged.
    let should_copy = match (std::fs::metadata(&source), std::fs::metadata(&destination)) {
        (Ok(source_meta), Ok(destination_meta)) => {
            let source_modified = source_meta.modified().ok();
            let destination_modified = destination_meta.modified().ok();
            // Do not use size alone: the smart-search FTS index is written
            // into the installed copy, which grows the file. Re-copying on a
            // size difference would overwrite that index (and can corrupt an
            // open database).
            match (source_modified, destination_modified) {
                (Some(source_time), Some(destination_time)) => {
                    source_time > destination_time
                }
                _ => source_meta.len() != destination_meta.len(),
            }
        }
        (Ok(_), Err(_)) => true,
        (Err(error), _) => {
            return Err(format!("Could not read bundled bible.db: {error}"));
        }
    };

    if should_copy {
        std::fs::copy(&source, &destination)
            .map_err(|error| format!("Could not install bible.db: {error}"))?;
    }

    Ok(destination)
}

// ---------------------------------------------------------------------------
// Bible translations
// ---------------------------------------------------------------------------

const TRANSLATION_PRIORITY: [&str; 5] = ["KJV", "NKJV", "NLT", "NIV", "MSG"];

fn translation_priority_rank(short_name: &str) -> usize {
    let label = short_name.trim();
    TRANSLATION_PRIORITY
        .iter()
        .position(|priority| priority.eq_ignore_ascii_case(label))
        .unwrap_or(TRANSLATION_PRIORITY.len())
}

/// Curated translation order shared with the frontend dropdown:
/// KJV, NKJV, NLT, NIV, MSG first, then everything else alphabetically.
fn sort_installed_translations(translations: &mut [InstalledTranslation]) {
    translations.sort_by(|a, b| {
        translation_priority_rank(&a.short_name)
            .cmp(&translation_priority_rank(&b.short_name))
            .then_with(|| {
                a.short_name
                    .to_lowercase()
                    .cmp(&b.short_name.to_lowercase())
            })
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstalledTranslation {
    id: String,
    name: String,
    short_name: String,
    language: String,
    verse_count: i64,
    installed_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VerseResult {
    book: String,
    chapter: i64,
    verse: i64,
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SmartSearchResult {
    kind: String,
    book: String,
    chapter: i64,
    verse: Option<i64>,
    reference: String,
    verses: Vec<VerseResult>,
    missing_verse: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Slide {
    id: i64,
    title: String,
    content: String,
    background_color: String,
    media_path: String,
    media_type: String,
    media_name: String,
    document: String,
    updated_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SlideMedia {
    path: String,
    media_type: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Song {
    id: i64,
    title: String,
    author: String,
    lyrics: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SubscriptionState {
    status: String,
    trial_start_date: String,
    is_subscribed: bool,
    renews_on: Option<String>,
    days_remaining: i64,
    email: Option<String>,
    expires_at: Option<String>,
    subscription_days_remaining: i64,
}

// 30-day activation tokens are signed by the landing page with this key.
// `build.rs` generates the constant from `LICENSE_SIGNING_SECRET` and refuses
// to produce a release build without it, so installers can never fall back to
// a public development key.
include!(concat!(env!("OUT_DIR"), "/signing_secret.rs"));
include!(concat!(env!("OUT_DIR"), "/deepgram_key.rs"));

fn resolve_deepgram_api_key() -> Option<String> {
    if let Ok(key) = std::env::var("DEEPGRAM_API_KEY") {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if DEEPGRAM_API_KEY_MASKED.is_empty() {
        return None;
    }
    let decoded: Vec<u8> = DEEPGRAM_API_KEY_MASKED
        .iter()
        .enumerate()
        .map(|(i, byte)| {
            byte ^ DEEPGRAM_API_KEY_MASK[i % DEEPGRAM_API_KEY_MASK.len()]
                ^ (i as u8).wrapping_mul(37)
        })
        .collect();
    let key = String::from_utf8(decoded).ok()?;
    let trimmed = key.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[derive(Debug, Deserialize)]
struct ActivationPayload {
    email: String,
    /// Prepaid credit tokens carry the number of hours purchased.
    #[serde(default)]
    hours: Option<i64>,
    /// Issued-at seconds, used in the credit signature.
    #[serde(default)]
    iat: Option<i64>,
    /// Legacy 30-day tokens carry an expiry instead.
    #[serde(default)]
    expires_at: Option<i64>,
    sig: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WalletState {
    purchased_minutes: i64,
    used_minutes: i64,
    remaining_minutes: i64,
}

const CANONICAL_BOOKS: &[&str] = &[
    "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua",
    "Judges", "Ruth", "1 Samuel", "2 Samuel", "1 Kings", "2 Kings",
    "1 Chronicles", "2 Chronicles", "Ezra", "Nehemiah", "Esther", "Job",
    "Psalms", "Proverbs", "Ecclesiastes", "Song of Solomon", "Isaiah",
    "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel", "Amos",
    "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai",
    "Zechariah", "Malachi", "Matthew", "Mark", "Luke", "John", "Acts",
    "Romans", "1 Corinthians", "2 Corinthians", "Galatians", "Ephesians",
    "Philippians", "Colossians", "1 Thessalonians", "2 Thessalonians",
    "1 Timothy", "2 Timothy", "Titus", "Philemon", "Hebrews", "James",
    "1 Peter", "2 Peter", "1 John", "2 John", "3 John", "Jude", "Revelation",
];

fn base_abbreviations(name: &str) -> &'static [&'static str] {
    match name {
        "genesis" => &["gen"],
        "exodus" => &["ex", "exo"],
        "leviticus" => &["lev"],
        "numbers" => &["num"],
        "deuteronomy" => &["deut", "dt"],
        "joshua" => &["josh"],
        "judges" => &["judg", "jdg"],
        "samuel" => &["sam"],
        "kings" => &["kgs", "ki"],
        "chronicles" => &["chron", "chr"],
        "ezra" => &["ezr"],
        "nehemiah" => &["neh"],
        "esther" => &["esth"],
        "psalms" => &["ps", "psa", "psalm", "pslm", "salm", "psm", "pss"],
        "proverbs" => &["prov", "pro"],
        "ecclesiastes" => &["eccl", "eccles", "ec"],
        "isaiah" => &["isa"],
        "jeremiah" => &["jer"],
        "lamentations" => &["lam"],
        "ezekiel" => &["ezek", "eze"],
        "daniel" => &["dan"],
        "hosea" => &["hos"],
        "obadiah" => &["obad"],
        "jonah" => &["jon"],
        "micah" => &["mic"],
        "nahum" => &["nah"],
        "habakkuk" => &["hab"],
        "zephaniah" => &["zeph"],
        "haggai" => &["hag"],
        "zechariah" => &["zech"],
        "malachi" => &["mal"],
        "matthew" => &["matt", "mt", "mat"],
        "mark" => &["mk"],
        "luke" => &["lk"],
        "john" => &["jn", "jhn"],
        "acts" => &["act"],
        "romans" => &["rom"],
        "corinthians" => &["cor", "corinth"],
        "galatians" => &["gal"],
        "ephesians" => &["eph"],
        "philippians" => &["phil", "philip", "php"],
        "colossians" => &["col"],
        "thessalonians" => &["th", "thes", "thess", "thessa"],
        "timothy" => &["tim"],
        "titus" => &["tit"],
        "philemon" => &["phm", "phlm", "philem", "phile"],
        "hebrews" => &["heb"],
        "james" => &["jas"],
        "peter" => &["pet"],
        "jude" => &["jud"],
        "revelation" => &["rev", "revelations"],
        _ => &[],
    }
}

fn numeric_prefixes(number: &str) -> &'static [&'static str] {
    match number {
        "1" => &["1", "first", "1st", "one", "i"],
        "2" => &["2", "second", "2nd", "two", "ii"],
        "3" => &["3", "third", "3rd", "three", "iii"],
        _ => &[],
    }
}

fn book_aliases() -> &'static Vec<(Vec<String>, &'static str)> {
    static ALIASES: OnceLock<Vec<(Vec<String>, &'static str)>> = OnceLock::new();
    ALIASES.get_or_init(|| {
        let mut aliases: Vec<(Vec<String>, &'static str)> = Vec::new();
        let mut add = |alias: &str, book: &'static str| {
            let tokens: Vec<String> = alias
                .split_whitespace()
                .map(|token| token.to_string())
                .collect();
            if !tokens.is_empty() {
                aliases.push((tokens, book));
            }
        };

        for book in CANONICAL_BOOKS {
            let lower = book.to_lowercase();
            add(&lower, book);

            if let Some((number, base)) = lower.split_once(' ') {
                let variants = std::iter::once(base).chain(
                    base_abbreviations(base).iter().copied(),
                );
                for variant in variants {
                    for prefix in numeric_prefixes(number) {
                        add(&format!("{prefix} {variant}"), book);
                    }
                }
            } else {
                for abbreviation in base_abbreviations(&lower) {
                    add(abbreviation, book);
                }
            }
        }

        // The First Three Rule: gen -> Genesis, cor -> Corinthians,
        // joh -> John, rev -> Revelation, and so on for every book. Numbered
        // books keep their prefix, with the "1" form also available bare.
        for book in CANONICAL_BOOKS {
            let lower = book.to_lowercase();
            let letters: String = lower
                .chars()
                .filter(|character| character.is_ascii_alphabetic())
                .collect();
            let short: String = letters.chars().take(3).collect();
            if let Some((number, base)) = lower.split_once(' ') {
                for prefix in numeric_prefixes(number) {
                    add(&format!("{prefix} {short}"), book);
                }
                let base_is_book = CANONICAL_BOOKS
                    .iter()
                    .any(|candidate| candidate.to_lowercase() == base);
                if number == "1" && !base_is_book {
                    add(&short, book);
                }
            } else {
                add(&short, book);
            }
        }

        // Spoken/printed variants that are not simple abbreviations.
        add("psalm", "Psalms");
        add("song of songs", "Song of Solomon");
        add("song of sol", "Song of Solomon");
        add("song sol", "Song of Solomon");
        add("song", "Song of Solomon");
        add("songs", "Song of Solomon");
        add("sos", "Song of Solomon");
        add("canticles", "Song of Solomon");
        add("cant", "Song of Solomon");
        add("acts of the apostles", "Acts");
        add("revelation of john", "Revelation");
        add("the revelation", "Revelation");

        aliases.sort_by(|a, b| {
            b.0.len()
                .cmp(&a.0.len())
                .then_with(|| b.0.join(" ").len().cmp(&a.0.join(" ").len()))
        });
        aliases
    })
}

fn normalize_tokens(input: &str) -> Vec<String> {
    let lower = input.to_lowercase().replace(['–', '—'], " - ");
    let mut spaced = String::with_capacity(lower.len() + 8);
    for character in lower.chars() {
        if character == ':' || character == '-' {
            spaced.push(' ');
            spaced.push(character);
            spaced.push(' ');
        } else if character.is_alphanumeric() || character.is_whitespace() {
            spaced.push(character);
        } else {
            spaced.push(' ');
        }
    }

    let mut tokens: Vec<String> = Vec::new();
    for raw in spaced.split_whitespace() {
        if raw == ":" || raw == "-" {
            continue;
        }
        let token = match raw {
            "first" | "1st" | "i" => "1",
            "second" | "2nd" | "ii" => "2",
            "third" | "3rd" | "iii" => "3",
            "cor" | "corinth" => "corinthians",
            "cha" | "ch" | "chap" | "chapt" | "chs" => "chapter",
            "vers" | "vrs" | "vs" | "v" | "vv" => "verse",
            _ => raw,
        };
        tokens.push(token.to_string());
    }

    // Split run-together book names such as "leukogenesis" -> "leuko" +
    // "genesis" so the final recognized book (Genesis) still parses.
    let mut expanded: Vec<String> = Vec::new();
    let mut suffix_aliases: Vec<String> = book_aliases()
        .iter()
        .filter(|(alias, _)| {
            alias.len() == 1
                && alias[0].len() >= 4
                && alias[0].chars().all(|character| character.is_ascii_alphabetic())
        })
        .map(|(alias, _)| alias[0].clone())
        .collect();
    suffix_aliases.sort_by_key(|alias| std::cmp::Reverse(alias.len()));
    suffix_aliases.dedup();
    for token in tokens {
        let mut split = false;
        if token.len() >= 6
            && token.chars().all(|character| character.is_ascii_alphabetic())
        {
            for alias in &suffix_aliases {
                if token.len() > alias.len() + 1 && token.ends_with(alias) {
                    expanded.push(token[..token.len() - alias.len()].to_string());
                    expanded.push(alias.clone());
                    split = true;
                    break;
                }
            }
        }
        if !split {
            expanded.push(token);
        }
    }

    // Convert spoken cardinal numbers to digits before reference parsing.
    let mut converted: Vec<String> = Vec::new();
    let mut index = 0;
    while index < expanded.len() {
        if card_number_word(&expanded[index]).is_some()
            || expanded[index] == "hundred"
            || expanded[index] == "thousand"
        {
            if let Some((value, next)) = number_phrase_at(&expanded, index) {
                converted.push(value.to_string());
                index = next;
                continue;
            }
        }
        converted.push(expanded[index].clone());
        index += 1;
    }

    // The common ASR error "5 Corinthians" is almost always "Second
    // Corinthians"; 2 Corinthians 5:17 is a real verse.
    for index in 0..converted.len().saturating_sub(1) {
        if (converted[index] == "5" || converted[index] == "five")
            && converted[index + 1] == "corinthians"
        {
            converted[index] = "2".to_string();
        }
    }
    converted
}

fn card_number_word(token: &str) -> Option<i64> {
    Some(match token {
        "one" => 1,
        "two" => 2,
        "three" => 3,
        "four" => 4,
        "five" => 5,
        "six" => 6,
        "seven" => 7,
        "eight" => 8,
        "nine" => 9,
        "ten" => 10,
        "eleven" => 11,
        "twelve" => 12,
        "thirteen" => 13,
        "fourteen" => 14,
        "fifteen" => 15,
        "sixteen" => 16,
        "seventeen" => 17,
        "eighteen" => 18,
        "nineteen" => 19,
        "twenty" => 20,
        "thirty" => 30,
        "forty" => 40,
        "fifty" => 50,
        "sixty" => 60,
        "seventy" => 70,
        "eighty" => 80,
        "ninety" => 90,
        _ => return None,
    })
}

fn small_number_at(tokens: &[String], index: usize) -> Option<(i64, usize)> {
    let word = tokens.get(index)?;
    let value = card_number_word(word)?;
    if (20..100).contains(&value) {
        if let Some(unit) = tokens.get(index + 1).and_then(|next| card_number_word(next)) {
            if (1..=9).contains(&unit) {
                return Some((value + unit, index + 2));
            }
        }
    }
    Some((value, index + 1))
}

fn number_phrase_at(tokens: &[String], index: usize) -> Option<(i64, usize)> {
    let (mut value, mut next_index) = small_number_at(tokens, index)?;
    if tokens.get(next_index).map(String::as_str) == Some("hundred") {
        value *= 100;
        next_index += 1;
        if tokens.get(next_index).map(String::as_str) == Some("and") {
            next_index += 1;
        }
        if let Some((sub, sub_end)) = small_number_at(tokens, next_index) {
            value += sub;
            next_index = sub_end;
        }
    } else if tokens.get(next_index).map(String::as_str) == Some("thousand") {
        value *= 1000;
        next_index += 1;
        if tokens.get(next_index).map(String::as_str) == Some("and") {
            next_index += 1;
        }
        if let Some((sub, sub_end)) = number_phrase_at(tokens, next_index) {
            value += sub;
            next_index = sub_end;
        }
    }
    Some((value, next_index))
}

fn levenshtein_distance(left: &str, right: &str) -> usize {
    if left == right {
        return 0;
    }
    let left_chars: Vec<char> = left.chars().collect();
    let right_chars: Vec<char> = right.chars().collect();
    let mut previous: Vec<usize> = (0..=left_chars.len()).collect();
    for (row, right_char) in right_chars.iter().enumerate() {
        let mut current = vec![row + 1; left_chars.len() + 1];
        for (column, left_char) in left_chars.iter().enumerate() {
            let cost = usize::from(left_char != right_char);
            current[column + 1] = (current[column] + 1)
                .min(previous[column + 1] + 1)
                .min(previous[column] + cost);
        }
        previous = current;
    }
    previous[left_chars.len()]
}

fn fuzzy_book_for_token(token: &str) -> Option<&'static str> {
    if token.len() < 4
        || !token.chars().all(|character| character.is_ascii_alphabetic())
    {
        return None;
    }
    let mut best: Option<(usize, &'static str)> = None;
    for (alias, book) in book_aliases() {
        if alias.len() != 1 || alias[0].len() < 4 {
            continue;
        }
        let joined = &alias[0];
        let longest = token.len().max(joined.len());
        let distance = levenshtein_distance(token, joined);
        let threshold = if longest >= 7 { 2 } else { 1 };
        if distance > threshold {
            continue;
        }
        if best
            .map(|(best_distance, _)| distance < best_distance)
            .unwrap_or(true)
        {
            best = Some((distance, book));
        }
    }
    best.map(|(_, book)| book)
}

fn word_number(token: &str) -> Option<i64> {
    Some(match token {
        "zero" | "oh" | "o" => 0,
        "one" => 1,
        "two" => 2,
        "three" => 3,
        "four" => 4,
        "five" => 5,
        "six" => 6,
        "seven" => 7,
        "eight" => 8,
        "nine" => 9,
        "ten" => 10,
        "eleven" => 11,
        "twelve" => 12,
        "thirteen" => 13,
        "fourteen" => 14,
        "fifteen" => 15,
        "sixteen" => 16,
        "seventeen" => 17,
        "eighteen" => 18,
        "nineteen" => 19,
        "twenty" => 20,
        "thirty" => 30,
        "forty" => 40,
        "fifty" => 50,
        "sixty" => 60,
        "seventy" => 70,
        "eighty" => 80,
        "ninety" => 90,
        _ => return None,
    })
}

fn extract_numbers(tokens: &[String]) -> Vec<i64> {
    let mut numbers = Vec::new();
    let mut index = 0;
    while index < tokens.len() {
        if let Ok(value) = tokens[index].parse::<i64>() {
            numbers.push(value);
            index += 1;
            continue;
        }
        if let Some(value) = word_number(&tokens[index]) {
            let mut total = value;
            if (20..100).contains(&value) {
                if let Some(next) = tokens.get(index + 1) {
                    if let Some(unit) = word_number(next) {
                        if (1..10).contains(&unit) {
                            total += unit;
                            index += 1;
                        }
                    }
                }
            }
            numbers.push(total);
        }
        index += 1;
    }
    numbers
}

struct ParsedReference {
    book: String,
    chapter: i64,
    verse: Option<i64>,
}

struct CompactReference {
    book: &'static str,
    digits: String,
}

fn book_for_alias(tokens: &[String]) -> Option<&'static str> {
    for (alias, book) in book_aliases() {
        if alias.len() != tokens.len() {
            continue;
        }
        if alias
            .iter()
            .zip(tokens.iter())
            .all(|(left, right)| left == right)
        {
            return Some(book);
        }
    }
    None
}

fn parse_military_reference(input: &str) -> Option<(String, i64, i64)> {
    let trimmed = input.trim();
    let mut parts = trimmed.split_whitespace();
    let first = parts.next()?;
    let verse_text = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if verse_text.is_empty()
        || !verse_text.chars().all(|character| character.is_ascii_digit())
    {
        return None;
    }

    let characters: Vec<char> = first.chars().collect();
    let mut index = 0;
    let mut prefix: Option<char> = None;
    if characters.len() >= 2
        && matches!(characters[0], '1' | '2' | '3')
        && characters[1].is_ascii_alphabetic()
    {
        prefix = Some(characters[0]);
        index = 1;
    }

    let letters_start = index;
    while index < characters.len() && characters[index].is_ascii_alphabetic() {
        index += 1;
    }
    let letters: String = characters[letters_start..index]
        .iter()
        .collect::<String>()
        .to_lowercase();
    if letters.len() < 2 || letters.len() > 5 {
        return None;
    }
    let digits: String = characters[index..].iter().collect();
    if digits.is_empty() || !digits.chars().all(|character| character.is_ascii_digit()) {
        return None;
    }

    // The First Three Rule also applies to the military format, so "JOHN3 16"
    // resolves through "joh".
    let short: String = letters.chars().take(3).collect();
    let alias_tokens: Vec<String> = match prefix {
        Some(number) => vec![number.to_string(), short],
        None => vec![short],
    };
    let book = book_for_alias(&alias_tokens)?;
    let chapter = digits.parse::<i64>().ok()?;
    let verse = verse_text.parse::<i64>().ok()?;
    if chapter <= 0 || verse <= 0 {
        return None;
    }
    Some((book.to_string(), chapter, verse))
}

fn parse_compact_reference(input: &str) -> Option<CompactReference> {
    let compact = input.trim().to_lowercase();
    if compact.is_empty()
        || compact
            .chars()
            .any(|character| character.is_whitespace() || ":.-".contains(character))
    {
        return None;
    }

    let characters: Vec<char> = compact.chars().collect();
    let mut index = 0;
    let mut prefix: Option<char> = None;
    if characters.len() >= 2
        && characters[0].is_ascii_digit()
        && characters[1].is_ascii_alphabetic()
    {
        prefix = Some(characters[0]);
        index = 1;
    }

    let letters_start = index;
    while index < characters.len() && characters[index].is_ascii_alphabetic() {
        index += 1;
    }
    if index == letters_start {
        return None;
    }
    let letters: String = characters[letters_start..index].iter().collect();
    let digits: String = characters[index..].iter().collect();
    if digits.len() < 2 || !digits.chars().all(|character| character.is_ascii_digit()) {
        return None;
    }

    let alias_tokens: Vec<String> = match prefix {
        Some(number) => vec![number.to_string(), letters],
        None => vec![letters],
    };
    let book = book_for_alias(&alias_tokens)?;
    Some(CompactReference { book, digits })
}

fn compact_digit_candidates(digits: &str) -> Vec<(i64, Option<i64>)> {
    if digits.len() == 1 {
        return digits
            .parse::<i64>()
            .map(|chapter| vec![(chapter, None)])
            .unwrap_or_default();
    }

    let split_order: Vec<usize> = match digits.len() {
        2 => vec![1],
        3 => vec![1, 2],
        4 => vec![2, 1, 3],
        5 => vec![2, 3, 1, 4],
        6 => vec![3, 2, 4, 1, 5],
        _ => (1..digits.len()).collect(),
    };

    let mut candidates = Vec::new();
    for split in split_order {
        if split == 0 || split >= digits.len() {
            continue;
        }
        let chapter_text = &digits[..split];
        let verse_text = &digits[split..];
        // "rev2010" must not be read as Revelation 2:010.
        if (chapter_text.len() > 1 && chapter_text.starts_with('0'))
            || (verse_text.len() > 1 && verse_text.starts_with('0'))
        {
            continue;
        }
        let chapter = chapter_text.parse::<i64>().ok();
        let verse = verse_text.parse::<i64>().ok();
        if let (Some(chapter), Some(verse)) = (chapter, verse) {
            if chapter > 0 && verse > 0 {
                candidates.push((chapter, Some(verse)));
            }
        }
    }
    candidates
}

fn parse_reference(input: &str) -> Option<ParsedReference> {
    let mut tokens = normalize_tokens(input);
    const LEADING_FILLERS: &[&str] = &[
        "the", "book", "of", "please", "turn", "open", "go", "read", "find",
        "show", "me", "to", "at",
    ];
    while tokens
        .first()
        .map(|token| LEADING_FILLERS.contains(&token.as_str()))
        .unwrap_or(false)
    {
        tokens.remove(0);
    }
    if tokens.is_empty() {
        return None;
    }

    let has_number = |slice: &[String]| {
        slice
            .iter()
            .any(|token| !token.is_empty() && token.chars().all(|c| c.is_ascii_digit()))
    };

    let mut best: Option<ParsedReference> = None;
    let mut index = 0;
    while index < tokens.len() {
        let mut matched: Option<(&'static str, usize)> = None;
        let mut exact_alias = false;
        for (alias, book) in book_aliases() {
            if index + alias.len() > tokens.len() {
                continue;
            }
            if tokens[index..index + alias.len()]
                .iter()
                .zip(alias.iter())
                .all(|(left, right)| left == right)
            {
                matched = Some((*book, alias.len()));
                exact_alias = true;
                break;
            }
        }
        if matched.is_none() {
            let token = &tokens[index];
            let rest = &tokens[index + 1..];
            let is_filler = LEADING_FILLERS.contains(&token.as_str())
                || matches!(
                    token.as_str(),
                    "chapter"
                        | "verse"
                        | "with"
                        | "and"
                        | "of"
                        | "dot"
                        | "colon"
                        | "point"
                );
            if !is_filler && has_number(rest) {
                if let Some(book) = fuzzy_book_for_token(token) {
                    matched = Some((book, 1));
                }
            }
        }

        let Some((book, alias_len)) = matched else {
            index += 1;
            continue;
        };
        let rest = &tokens[index + alias_len..];
        // A phrase with repeated chapter markers ("chapter four one to
        // chapter four verse eight") uses the final chapter phrase.
        let numeric_slice = match rest.iter().rposition(|token| token == "chapter") {
            Some(last_chapter) => &rest[last_chapter..],
            None => rest,
        };
        if exact_alias && index == 0 || has_number(numeric_slice) {
            let numbers = extract_numbers(numeric_slice);
            let chapter = numbers.first().copied().unwrap_or(1);
            // A chapter-only reference selects its first verse so the preview
            // pane and Space-to-present work without an extra keystroke.
            let verse = numbers.get(1).copied().or(Some(1));
            best = Some(ParsedReference {
                book: (*book).to_string(),
                chapter,
                verse,
            });
        }
        index += alias_len.max(1);
    }
    best
}

fn reference_label(book: &str, chapter: i64, verse: Option<i64>) -> String {
    match verse {
        Some(verse) => format!("{book} {chapter}:{verse}"),
        None => format!("{book} {chapter}"),
    }
}

async fn fetch_chapter(
    conn: &mut SqliteConnection,
    translation: &str,
    book: &str,
    chapter: i64,
) -> Result<Vec<VerseResult>, String> {
    let rows = sqlx::query(
        "SELECT book, chapter, verse, text FROM verses
          WHERE translation = ? AND book = ? COLLATE NOCASE AND chapter = ?
          ORDER BY verse",
    )
    .bind(translation)
    .bind(book)
    .bind(chapter)
    .fetch_all(&mut *conn)
    .await
    .map_err(|error| format!("Could not read chapter: {error}"))?;

    Ok(rows
        .into_iter()
        .map(|row| VerseResult {
            book: row.get::<String, _>("book"),
            chapter: row.get::<i64, _>("chapter"),
            verse: row.get::<i64, _>("verse"),
            text: row.get::<String, _>("text"),
        })
        .collect())
}

static FTS_INIT_LOCK: AsyncMutex<()> = AsyncMutex::const_new(());

async fn ensure_fts(
    conn: &mut SqliteConnection,
    translation: &str,
) -> Result<(), String> {
    let _guard = FTS_INIT_LOCK.lock().await;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS verses_fts_meta (
            translation TEXT PRIMARY KEY,
            indexed_at TEXT DEFAULT CURRENT_TIMESTAMP
        )",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not create FTS metadata: {error}"))?;

    let indexed: Option<String> = sqlx::query_scalar(
        "SELECT translation FROM verses_fts_meta WHERE translation = ?",
    )
    .bind(translation)
    .fetch_optional(&mut *conn)
    .await
    .map_err(|error| format!("Could not read FTS metadata: {error}"))?;

    if indexed.is_some() {
        return Ok(());
    }

    sqlx::query(
        "CREATE VIRTUAL TABLE IF NOT EXISTS verses_fts USING fts5(
            text,
            translation UNINDEXED,
            book UNINDEXED,
            chapter UNINDEXED,
            verse UNINDEXED
        )",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not create verses_fts: {error}"))?;

    let mut transaction = conn
        .begin()
        .await
        .map_err(|error| format!("Could not start FTS build: {error}"))?;

    sqlx::query("DELETE FROM verses_fts WHERE translation = ?")
        .bind(translation)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Could not reset FTS rows: {error}"))?;

    sqlx::query(
        "INSERT INTO verses_fts(text, translation, book, chapter, verse)
         SELECT text, translation, book, chapter, verse
           FROM verses WHERE translation = ?",
    )
    .bind(translation)
    .execute(&mut *transaction)
    .await
    .map_err(|error| format!("Could not index translation: {error}"))?;

    sqlx::query(
        "INSERT OR REPLACE INTO verses_fts_meta(translation) VALUES(?)",
    )
    .bind(translation)
    .execute(&mut *transaction)
    .await
    .map_err(|error| format!("Could not mark FTS indexed: {error}"))?;

    transaction
        .commit()
        .await
        .map_err(|error| format!("Could not commit FTS build: {error}"))?;

    // Reclaim the pages the FTS rebuild replaced so a locally installed Bible
    // translation does not leave bible.db permanently bloated.
    sqlx::query("VACUUM")
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not compact bible.db after FTS build: {error}"))?;
    Ok(())
}

async fn search_verse_text(
    conn: &mut SqliteConnection,
    translation: &str,
    query: &str,
) -> Result<Option<VerseResult>, String> {
    ensure_fts(conn, translation).await?;

    let lower = query.to_lowercase();
    let words: Vec<String> = lower
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| word.to_string())
        .collect();
    if words.is_empty() {
        return Ok(None);
    }

    let phrase = format!("\"{}\"", words.join(" "));
    let mut candidates = vec![phrase, words.join(" ")];
    candidates.dedup();

    for candidate in candidates {
        let row = sqlx::query(
            "SELECT book, chapter, verse, text FROM verses_fts
              WHERE verses_fts MATCH ? AND translation = ?
              ORDER BY rank LIMIT 1",
        )
        .bind(candidate)
        .bind(translation)
        .fetch_optional(&mut *conn)
        .await
        .map_err(|error| format!("FTS search failed: {error}"))?;

        if let Some(row) = row {
            return Ok(Some(VerseResult {
                book: row.get::<String, _>("book"),
                chapter: row.get::<i64, _>("chapter"),
                verse: row.get::<i64, _>("verse"),
                text: row.get::<String, _>("text"),
            }));
        }
    }
    Ok(None)
}

async fn resolve_explicit_verse(
    conn: &mut SqliteConnection,
    translation: &str,
    book: &str,
    chapter: i64,
    verse: i64,
) -> Result<SmartSearchResult, String> {
    let verses = fetch_chapter(conn, translation, book, chapter).await?;
    let exists = verses.iter().any(|row| row.verse == verse);
    let reference = reference_label(book, chapter, Some(verse));
    if exists {
        Ok(SmartSearchResult {
            kind: "direct".to_string(),
            book: book.to_string(),
            chapter,
            verse: Some(verse),
            reference,
            verses,
            missing_verse: None,
        })
    } else {
        Ok(SmartSearchResult {
            kind: "missing".to_string(),
            book: book.to_string(),
            chapter,
            verse: Some(verse),
            reference,
            verses: Vec::new(),
            missing_verse: Some(verse),
        })
    }
}

async fn resolve_compact_reference(
    conn: &mut SqliteConnection,
    translation: &str,
    compact: CompactReference,
) -> Result<SmartSearchResult, String> {
    let candidates = compact_digit_candidates(&compact.digits);
    let mut valid: Vec<(i64, Option<i64>, Vec<VerseResult>)> = Vec::new();

    for (chapter, verse) in &candidates {
        let verses = fetch_chapter(conn, translation, compact.book, *chapter).await?;
        match verse {
            Some(verse) if verses.iter().any(|row| row.verse == *verse) => {
                valid.push((*chapter, Some(*verse), verses));
            }
            None if !verses.is_empty() => {
                valid.push((*chapter, None, verses));
            }
            _ => {}
        }
    }

    // Ambiguous strings such as "rev174" can produce more than one existing
    // split. The smaller chapter is the operator's most likely intent.
    if let Some((chapter, verse, verses)) = valid
        .into_iter()
        .min_by_key(|(chapter, _, _)| *chapter)
    {
        // A compact chapter-only reference (for example "jn3") also selects
        // verse 1 when it exists, matching the explicit parser.
        let verse = verse.or_else(|| {
            verses
                .iter()
                .any(|row| row.verse == 1)
                .then_some(1)
        });
        let reference = reference_label(compact.book, chapter, verse);
        return Ok(SmartSearchResult {
            kind: "direct".to_string(),
            book: compact.book.to_string(),
            chapter,
            verse,
            reference,
            verses,
            missing_verse: None,
        });
    }

    let (chapter, verse) = candidates.first().copied().unwrap_or((0, None));
    Ok(SmartSearchResult {
        kind: "missing".to_string(),
        book: compact.book.to_string(),
        chapter,
        verse,
        reference: reference_label(compact.book, chapter, verse),
        verses: Vec::new(),
        missing_verse: verse,
    })
}

async fn resolve_parsed_reference(
    conn: &mut SqliteConnection,
    translation: &str,
    parsed: ParsedReference,
) -> Result<SmartSearchResult, String> {
    let verses = fetch_chapter(
        conn,
        translation,
        &parsed.book,
        parsed.chapter,
    )
    .await?;
    let selected = parsed.verse.and_then(|verse| {
        verses
            .iter()
            .any(|row| row.verse == verse)
            .then_some(verse)
    });
    let missing_verse = parsed.verse.filter(|verse| Some(*verse) != selected);
    let reference =
        reference_label(&parsed.book, parsed.chapter, parsed.verse);
    let kind = if missing_verse.is_some() {
        "missing"
    } else if verses.is_empty() {
        "empty"
    } else {
        "direct"
    };
    Ok(SmartSearchResult {
        kind: kind.to_string(),
        book: parsed.book,
        chapter: parsed.chapter,
        verse: selected,
        reference,
        verses,
        missing_verse,
    })
}

#[tauri::command]
async fn smart_search(
    app: tauri::AppHandle,
    query: String,
    translation: String,
) -> Result<SmartSearchResult, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(SmartSearchResult {
            kind: "empty".to_string(),
            book: String::new(),
            chapter: 0,
            verse: None,
            reference: String::new(),
            verses: Vec::new(),
            missing_verse: None,
        });
    }

    let mut conn = connect_bible_db(&app).await?;

    // Military fast format: "REV22 10", "PSA10 9", "1PET2 10".
    if let Some((book, chapter, verse)) = parse_military_reference(trimmed) {
        return resolve_explicit_verse(
            &mut conn,
            &translation,
            &book,
            chapter,
            verse,
        )
        .await;
    }

    // Type-to-live formats such as "jn316", "exo38" and "rev2210".
    if let Some(compact) = parse_compact_reference(trimmed) {
        return resolve_compact_reference(&mut conn, &translation, compact).await;
    }

    if let Some(parsed) = parse_reference(trimmed) {
        return resolve_parsed_reference(&mut conn, &translation, parsed).await;
    }

    if let Some(best) = search_verse_text(&mut conn, &translation, trimmed).await? {
        let verses = fetch_chapter(
            &mut conn,
            &translation,
            &best.book,
            best.chapter,
        )
        .await?;
        let reference = reference_label(&best.book, best.chapter, Some(best.verse));
        return Ok(SmartSearchResult {
            kind: "semantic".to_string(),
            book: best.book,
            chapter: best.chapter,
            verse: Some(best.verse),
            reference,
            verses,
            missing_verse: None,
        });
    }

    Ok(SmartSearchResult {
        kind: "empty".to_string(),
        book: String::new(),
        chapter: 0,
        verse: None,
        reference: String::new(),
        verses: Vec::new(),
        missing_verse: None,
    })
}

async fn connect_bible_db(app: &tauri::AppHandle) -> Result<SqliteConnection, String> {
    let path = copy_bible_database(app)?;
    let options = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(30));

    SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| format!("Could not open bible.db: {error}"))
}

async fn ensure_translation_tables(conn: &mut SqliteConnection) -> Result<(), String> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS translations (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            short_name TEXT,
            language TEXT,
            verse_count INTEGER NOT NULL DEFAULT 0,
            installed_at TEXT DEFAULT CURRENT_TIMESTAMP
        )",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not create the translations table: {error}"))?;

    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM translations")
        .fetch_one(&mut *conn)
        .await
        .map_err(|error| format!("Could not read the translations table: {error}"))?;

    // The eBible build already ships names, short codes, and verse counts.
    // Only backfill older databases that have no metadata table yet.
    if existing == 0 {
        sqlx::query(
            "INSERT OR IGNORE INTO translations (id, name, short_name, language, verse_count)
             SELECT DISTINCT translation, translation, translation, 'English', 0 FROM verses",
        )
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not backfill translation metadata: {error}"))?;

        sqlx::query(
            "UPDATE translations
                SET verse_count = (
                    SELECT COUNT(*) FROM verses WHERE verses.translation = translations.id
                )",
        )
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not refresh translation counts: {error}"))?;

        // The backfilled metadata only runs on legacy databases; compact the
        // file once so the new translations table and indexes are packed.
        sqlx::query("VACUUM")
            .execute(&mut *conn)
            .await
            .map_err(|error| {
                format!("Could not compact bible.db after translation metadata: {error}")
            })?;
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Slides and songs
// ---------------------------------------------------------------------------

/// User-created content lives in its own database. Keeping it separate from the
/// bundled Bible database means a Bible update can never overwrite slides or
/// songs the operator created.
fn studio_db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Could not resolve app config directory: {error}"))?;

    std::fs::create_dir_all(&config_dir)
        .map_err(|error| format!("Could not create app config directory: {error}"))?;

    Ok(config_dir.join("studio.db"))
}

fn studio_media_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Could not resolve app config directory: {error}"))?;

    let media_dir = config_dir.join("media");
    std::fs::create_dir_all(&media_dir)
        .map_err(|error| format!("Could not create the media directory: {error}"))?;

    Ok(media_dir)
}

fn safe_media_stem(input: &str) -> String {
    let mut stem = String::new();
    for character in input.chars().take(48) {
        if character.is_ascii_alphanumeric() {
            stem.push(character.to_ascii_lowercase());
        } else if character == '-' || character == '_' {
            stem.push(character);
        } else if character.is_whitespace() {
            stem.push('-');
        }
    }

    let stem = stem.trim_matches('-').to_string();
    if stem.is_empty() {
        "media".to_string()
    } else {
        stem
    }
}

async fn connect_studio_db(app: &tauri::AppHandle) -> Result<SqliteConnection, String> {
    let path = studio_db_path(app)?;
    let options = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .busy_timeout(Duration::from_secs(30));

    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| format!("Could not open studio.db: {error}"))?;

    ensure_studio_tables(&mut conn).await?;
    Ok(conn)
}

async fn ensure_studio_tables(conn: &mut SqliteConnection) -> Result<(), String> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS slides (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            background_color TEXT NOT NULL DEFAULT '#101014',
            media_path TEXT NOT NULL DEFAULT '',
            media_type TEXT NOT NULL DEFAULT '',
            media_name TEXT NOT NULL DEFAULT '',
            document TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        )",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not create the slides table: {error}"))?;

    // Existing Phase 22 studios have a slides table without media columns.
    let columns = sqlx::query("PRAGMA table_info(slides)")
        .fetch_all(&mut *conn)
        .await
        .map_err(|error| format!("Could not inspect the slides table: {error}"))?;
    let has_column = |name: &str| {
        columns
            .iter()
            .any(|row| row.get::<String, _>("name") == name)
    };

    if !has_column("media_path") {
        sqlx::query(
            "ALTER TABLE slides ADD COLUMN media_path TEXT NOT NULL DEFAULT ''",
        )
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not add slides.media_path: {error}"))?;
    }
    if !has_column("media_type") {
        sqlx::query(
            "ALTER TABLE slides ADD COLUMN media_type TEXT NOT NULL DEFAULT ''",
        )
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not add slides.media_type: {error}"))?;
    }
    if !has_column("media_name") {
        sqlx::query(
            "ALTER TABLE slides ADD COLUMN media_name TEXT NOT NULL DEFAULT ''",
        )
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not add slides.media_name: {error}"))?;
    }
    if !has_column("document") {
        sqlx::query(
            "ALTER TABLE slides ADD COLUMN document TEXT NOT NULL DEFAULT ''",
        )
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not add slides.document: {error}"))?;
    }
    if !has_column("updated_at") {
        sqlx::query(
            "ALTER TABLE slides ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''",
        )
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not add slides.updated_at: {error}"))?;
    }

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS songs (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            author TEXT NOT NULL DEFAULT '',
            lyrics TEXT NOT NULL DEFAULT ''
        )",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not create the songs table: {error}"))?;

    // The trial starts the first time the app opens and is stored locally so
    // it survives restarts. Paid access is a 30-day window keyed to the
    // customer email that received the activation token.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS subscription (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            trial_start_date TEXT NOT NULL,
            is_subscribed INTEGER NOT NULL DEFAULT 0,
            renews_on TEXT,
            email TEXT,
            expires_at INTEGER
        )",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not create the subscription table: {error}"))?;

    // Installations created during Phase 39 lack the email and expiry columns.
    let subscription_columns = sqlx::query("PRAGMA table_info(subscription)")
        .fetch_all(&mut *conn)
        .await
        .map_err(|error| format!("Could not inspect the subscription table: {error}"))?;
    let has_subscription_column = |name: &str| {
        subscription_columns
            .iter()
            .any(|row| row.get::<String, _>("name") == name)
    };

    if !has_subscription_column("email") {
        sqlx::query("ALTER TABLE subscription ADD COLUMN email TEXT")
            .execute(&mut *conn)
            .await
            .map_err(|error| format!("Could not add subscription.email: {error}"))?;
    }
    if !has_subscription_column("expires_at") {
        sqlx::query("ALTER TABLE subscription ADD COLUMN expires_at INTEGER")
            .execute(&mut *conn)
            .await
            .map_err(|error| format!("Could not add subscription.expires_at: {error}"))?;
    }

    sqlx::query(
        "INSERT OR IGNORE INTO subscription (id, trial_start_date)
         VALUES (1, datetime('now'))",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not start the Lite Room trial: {error}"))?;

    Ok(())
}

#[tauri::command]
async fn get_all_slides(app: tauri::AppHandle) -> Result<Vec<Slide>, String> {
    let mut conn = connect_studio_db(&app).await?;

    let rows = sqlx::query(
        "SELECT id, title, content, background_color,
                media_path, media_type, media_name, document, updated_at
           FROM slides
          ORDER BY id DESC",
    )
    .fetch_all(&mut conn)
    .await
    .map_err(|error| format!("Could not read slides: {error}"))?;

    Ok(rows
        .into_iter()
        .map(|row| Slide {
            id: row.get::<i64, _>("id"),
            title: row.get::<String, _>("title"),
            content: row.get::<String, _>("content"),
            background_color: row.get::<String, _>("background_color"),
            media_path: row.get::<String, _>("media_path"),
            media_type: row.get::<String, _>("media_type"),
            media_name: row.get::<String, _>("media_name"),
            document: row.get::<String, _>("document"),
            updated_at: row.get::<String, _>("updated_at"),
        })
        .collect())
}

#[tauri::command]
async fn create_slide(
    app: tauri::AppHandle,
    title: String,
    content: String,
    background_color: String,
    media_path: String,
    media_type: String,
    media_name: String,
    document: String,
    updated_at: String,
) -> Result<Slide, String> {
    let mut conn = connect_studio_db(&app).await?;

    sqlx::query(
        "INSERT INTO slides
            (title, content, background_color, media_path, media_type, media_name, document, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )
    .bind(&title)
    .bind(&content)
    .bind(&background_color)
    .bind(&media_path)
    .bind(&media_type)
    .bind(&media_name)
    .bind(&document)
    .bind(&updated_at)
    .execute(&mut conn)
    .await
    .map_err(|error| format!("Could not create slide: {error}"))?;

    let id: i64 = sqlx::query_scalar("SELECT last_insert_rowid()")
        .fetch_one(&mut conn)
        .await
        .map_err(|error| format!("Could not read the new slide id: {error}"))?;

    Ok(Slide {
        id,
        title,
        content,
        background_color,
        media_path,
        media_type,
        media_name,
        document,
        updated_at,
    })
}

#[tauri::command]
async fn update_slide(
    app: tauri::AppHandle,
    id: i64,
    title: String,
    content: String,
    background_color: String,
    media_path: String,
    media_type: String,
    media_name: String,
    document: String,
    updated_at: String,
) -> Result<(), String> {
    let mut conn = connect_studio_db(&app).await?;

    let result = sqlx::query(
        "UPDATE slides
            SET title = ?1,
                content = ?2,
                background_color = ?3,
                media_path = ?4,
                media_type = ?5,
                media_name = ?6,
                document = ?7,
                updated_at = ?8
          WHERE id = ?9",
    )
    .bind(&title)
    .bind(&content)
    .bind(&background_color)
    .bind(&media_path)
    .bind(&media_type)
    .bind(&media_name)
    .bind(&document)
    .bind(&updated_at)
    .bind(id)
    .execute(&mut conn)
    .await
    .map_err(|error| format!("Could not update slide: {error}"))?;

    if result.rows_affected() == 0 {
        return Err(format!("Slide {id} was not found"));
    }

    Ok(())
}

#[tauri::command]
async fn delete_slide(app: tauri::AppHandle, id: i64) -> Result<(), String> {
    let mut conn = connect_studio_db(&app).await?;

    let result = sqlx::query("DELETE FROM slides WHERE id = ?1")
        .bind(id)
        .execute(&mut conn)
        .await
        .map_err(|error| format!("Could not delete slide: {error}"))?;

    if result.rows_affected() == 0 {
        return Err(format!("Slide {id} was not found"));
    }

    Ok(())
}

#[tauri::command]
fn copy_slide_media(source: &PathBuf, media_dir: &PathBuf) -> Result<SlideMedia, String> {
    if !source.is_file() {
        return Err("Choose an existing image or video file.".to_string());
    }

    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let media_type = match extension.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" => "image",
        "mp4" | "mov" | "m4v" | "webm" => "video",
        _ => {
            return Err(
                "Supported media: PNG, JPG, WEBP, GIF, BMP, MP4, MOV, M4V, WEBM."
                    .to_string(),
            )
        }
    };

    let media_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Imported media")
        .to_string();
    let stem = safe_media_stem(
        source
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("media"),
    );
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let destination = media_dir.join(format!("{stamp}-{stem}.{extension}"));

    std::fs::copy(source, &destination)
        .map_err(|error| format!("Could not copy media: {error}"))?;

    Ok(SlideMedia {
        path: destination.to_string_lossy().into_owned(),
        media_type: media_type.to_string(),
        name: media_name,
    })
}

#[tauri::command]
async fn import_slide_media(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<SlideMedia, String> {
    let media_dir = studio_media_dir(&app)?;
    let source = PathBuf::from(&source_path);

    tauri::async_runtime::spawn_blocking(move || {
        copy_slide_media(&source, &media_dir)
    })
    .await
    .map_err(|error| format!("Could not import media: {error}"))?
}

#[tauri::command]
async fn delete_slide_media(app: tauri::AppHandle, path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Ok(());
    }

    let media_dir = studio_media_dir(&app)?;
    let canonical_dir = std::fs::canonicalize(&media_dir)
        .map_err(|error| format!("Could not resolve the media directory: {error}"))?;

    let candidate = match std::fs::canonicalize(&path) {
        Ok(path) => path,
        // The file may already have been removed; treat it as success.
        Err(_) => return Ok(()),
    };

    if !candidate.starts_with(&canonical_dir) {
        return Err(
            "Refusing to delete a file outside the slide media folder.".to_string(),
        );
    }

    if candidate.is_file() {
        std::fs::remove_file(&candidate)
            .map_err(|error| format!("Could not remove slide media: {error}"))?;
    }

    Ok(())
}

#[tauri::command]
async fn get_all_songs(app: tauri::AppHandle) -> Result<Vec<Song>, String> {
    let mut conn = connect_studio_db(&app).await?;

    let rows = sqlx::query(
        "SELECT id, title, author, lyrics
           FROM songs
          ORDER BY title COLLATE NOCASE, id",
    )
    .fetch_all(&mut conn)
    .await
    .map_err(|error| format!("Could not read songs: {error}"))?;

    Ok(rows
        .into_iter()
        .map(|row| Song {
            id: row.get::<i64, _>("id"),
            title: row.get::<String, _>("title"),
            author: row.get::<String, _>("author"),
            lyrics: row.get::<String, _>("lyrics"),
        })
        .collect())
}

#[tauri::command]
async fn create_song(
    app: tauri::AppHandle,
    title: String,
    author: String,
    lyrics: String,
) -> Result<Song, String> {
    let mut conn = connect_studio_db(&app).await?;

    sqlx::query("INSERT INTO songs (title, author, lyrics) VALUES (?1, ?2, ?3)")
        .bind(&title)
        .bind(&author)
        .bind(&lyrics)
        .execute(&mut conn)
        .await
        .map_err(|error| format!("Could not create song: {error}"))?;

    let id: i64 = sqlx::query_scalar("SELECT last_insert_rowid()")
        .fetch_one(&mut conn)
        .await
        .map_err(|error| format!("Could not read the new song id: {error}"))?;

    Ok(Song {
        id,
        title,
        author,
        lyrics,
    })
}

#[tauri::command]
async fn update_song(
    app: tauri::AppHandle,
    id: i64,
    title: String,
    author: String,
    lyrics: String,
) -> Result<(), String> {
    let mut conn = connect_studio_db(&app).await?;

    let result = sqlx::query(
        "UPDATE songs
            SET title = ?1, author = ?2, lyrics = ?3
          WHERE id = ?4",
    )
    .bind(&title)
    .bind(&author)
    .bind(&lyrics)
    .bind(id)
    .execute(&mut conn)
    .await
    .map_err(|error| format!("Could not update song: {error}"))?;

    if result.rows_affected() == 0 {
        return Err(format!("Song {id} was not found"));
    }

    Ok(())
}

#[tauri::command]
async fn delete_song(app: tauri::AppHandle, id: i64) -> Result<(), String> {
    let mut conn = connect_studio_db(&app).await?;

    let result = sqlx::query("DELETE FROM songs WHERE id = ?1")
        .bind(id)
        .execute(&mut conn)
        .await
        .map_err(|error| format!("Could not delete song: {error}"))?;

    if result.rows_affected() == 0 {
        return Err(format!("Song {id} was not found"));
    }

    Ok(())
}

/// Reusable HMAC for activation tokens. Mirrors the landing page signer.
fn hmac_hex(input: &str) -> String {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;

    let mut mac = Hmac::<Sha256>::new_from_slice(LICENSE_SIGNING_SECRET.as_bytes())
        .expect("HMAC accepts keys of any length");
    mac.update(input.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Legacy 30-day token signature: `email|expires_at`.
fn activation_hash(email: &str, expires_at_ms: i64) -> String {
    hmac_hex(&format!(
        "{}|{}",
        email.trim().to_lowercase(),
        expires_at_ms
    ))
}

/// Prepaid credit signature: `email|hours|issued_at`.
fn credit_hash(email: &str, hours: i64, issued_at: i64) -> String {
    hmac_hex(&format!(
        "{}|{}|{}",
        email.trim().to_lowercase(),
        hours,
        issued_at
    ))
}

fn verify_activation_token(
    token: &str,
    entered_email: &str,
) -> Result<ActivationPayload, String> {
    use base64::Engine;

    let cleaned: String = token
        .trim()
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();

    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(cleaned.as_bytes())
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(cleaned.as_bytes()))
        .or_else(|_| base64::engine::general_purpose::STANDARD.decode(cleaned.as_bytes()))
        .map_err(|_| "token_invalid".to_string())?;

    let payload: ActivationPayload =
        serde_json::from_slice(&decoded).map_err(|_| "token_invalid".to_string())?;

    if let Some(hours) = payload.hours {
        if !(1..=10_000).contains(&hours) {
            return Err("token_invalid".to_string());
        }
        let expected = credit_hash(
            &payload.email,
            hours,
            payload.iat.unwrap_or(0),
        );
        if !expected.eq_ignore_ascii_case(&payload.sig) {
            return Err("token_invalid".to_string());
        }
    } else if let Some(expires_at) = payload.expires_at {
        let expected = activation_hash(&payload.email, expires_at);
        if !expected.eq_ignore_ascii_case(&payload.sig) {
            return Err("token_invalid".to_string());
        }

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0);
        if expires_at <= now_ms {
            return Err("token_expired".to_string());
        }
    } else {
        return Err("token_invalid".to_string());
    }

    if payload.email.trim().to_lowercase() != entered_email.trim().to_lowercase() {
        return Err("email_mismatch".to_string());
    }

    Ok(payload)
}

async fn ensure_wallet(conn: &mut SqliteConnection) -> Result<(), String> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS wallet (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            total_minutes_purchased INTEGER NOT NULL DEFAULT 0,
            total_minutes_used INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not create the wallet table: {error}"))?;

    sqlx::query("INSERT OR IGNORE INTO wallet (id) VALUES (1)")
        .execute(&mut *conn)
        .await
        .map_err(|error| format!("Could not initialize the wallet: {error}"))?;

    Ok(())
}

async fn read_wallet(conn: &mut SqliteConnection) -> Result<WalletState, String> {
    ensure_wallet(conn).await?;

    let row = sqlx::query(
        "SELECT total_minutes_purchased,
                total_minutes_used,
                MAX(0, total_minutes_purchased - total_minutes_used) AS remaining
           FROM wallet
          WHERE id = 1",
    )
    .fetch_one(&mut *conn)
    .await
    .map_err(|error| format!("Could not read the wallet: {error}"))?;

    Ok(WalletState {
        purchased_minutes: row.get::<i64, _>("total_minutes_purchased"),
        used_minutes: row.get::<i64, _>("total_minutes_used"),
        remaining_minutes: row.get::<i64, _>("remaining"),
    })
}

async fn read_subscription_state(
    conn: &mut SqliteConnection,
) -> Result<SubscriptionState, String> {
    sqlx::query(
        "INSERT OR IGNORE INTO subscription (id, trial_start_date)
         VALUES (1, datetime('now'))",
    )
    .execute(&mut *conn)
    .await
    .map_err(|error| format!("Could not initialize the trial: {error}"))?;

    let row = sqlx::query(
        "SELECT trial_start_date,
                COALESCE(email, '') AS email,
                expires_at,
                COALESCE(strftime('%Y-%m-%dT%H:%M:%SZ', expires_at, 'unixepoch'), '') AS expires_at_iso,
                CASE
                    WHEN expires_at IS NOT NULL
                     AND expires_at > CAST(strftime('%s', 'now') AS INTEGER)
                    THEN 1 ELSE 0
                END AS subscribed,
                CAST(
                    MAX(0, COALESCE(expires_at, 0) - CAST(strftime('%s', 'now') AS INTEGER)) / 86400
                    AS INTEGER
                ) AS subscription_days_remaining,
                CAST(julianday('now') - julianday(trial_start_date) AS INTEGER) AS days_used
           FROM subscription
          WHERE id = 1",
    )
    .fetch_one(&mut *conn)
    .await
    .map_err(|error| format!("Could not read the subscription: {error}"))?;

    let is_subscribed = row.get::<i64, _>("subscribed") != 0;
    let days_used = row.get::<i64, _>("days_used").max(0);
    let days_remaining = (14 - days_used).clamp(0, 14);
    let status = if is_subscribed {
        "active"
    } else if days_remaining > 0 {
        "trial"
    } else {
        "expired"
    };

    let email = row.get::<String, _>("email");
    let expires_at_iso = row.get::<String, _>("expires_at_iso");

    Ok(SubscriptionState {
        status: status.to_string(),
        trial_start_date: row.get::<String, _>("trial_start_date"),
        is_subscribed,
        renews_on: if expires_at_iso.is_empty() {
            None
        } else {
            Some(expires_at_iso.clone())
        },
        days_remaining,
        email: if email.is_empty() { None } else { Some(email) },
        expires_at: if expires_at_iso.is_empty() {
            None
        } else {
            Some(expires_at_iso)
        },
        subscription_days_remaining: row.get::<i64, _>("subscription_days_remaining"),
    })
}

/// Local subscription state. The trial is 14 days from the first launch; a
/// verified activation token sets a 30-day paid window.
#[tauri::command]
async fn get_subscription_state(app: tauri::AppHandle) -> Result<SubscriptionState, String> {
    let mut conn = connect_studio_db(&app).await?;
    read_subscription_state(&mut conn).await
}

/// Remember the email the operator intends to pay with, so the field and
/// Paystack checkout stay in sync across restarts.
#[tauri::command]
async fn set_subscription_email(app: tauri::AppHandle, email: String) -> Result<(), String> {
    let mut conn = connect_studio_db(&app).await?;

    sqlx::query("UPDATE subscription SET email = ?1 WHERE id = 1")
        .bind(email.trim().to_lowercase())
        .execute(&mut conn)
        .await
        .map_err(|error| format!("Could not save the subscription email: {error}"))?;

    Ok(())
}

/// Verify a landing-page activation token, enforce email binding, and store
/// the expiry. Returns machine-readable codes so the UI can show the right
/// toast: `email_mismatch`, `token_expired`, or `token_invalid`.
#[tauri::command]
async fn activate_subscription(
    app: tauri::AppHandle,
    token: String,
    email: String,
) -> Result<SubscriptionState, String> {
    let payload = verify_activation_token(&token, &email)?;
    let mut conn = connect_studio_db(&app).await?;
    let normalized_email = payload.email.trim().to_lowercase();

    sqlx::query("UPDATE subscription SET email = ?1 WHERE id = 1")
        .bind(&normalized_email)
        .execute(&mut conn)
        .await
        .map_err(|error| format!("Could not save the subscription email: {error}"))?;

    if let Some(hours) = payload.hours {
        ensure_wallet(&mut conn).await?;
        sqlx::query(
            "UPDATE wallet
                SET total_minutes_purchased = total_minutes_purchased + ?1
              WHERE id = 1",
        )
        .bind(hours.saturating_mul(60))
        .execute(&mut conn)
        .await
        .map_err(|error| format!("Could not add the wallet credit: {error}"))?;
    } else if let Some(expires_at_ms) = payload.expires_at {
        sqlx::query(
            "UPDATE subscription
                SET expires_at = MAX(COALESCE(expires_at, 0), ?2),
                    is_subscribed = 1,
                    renews_on = datetime(?2, 'unixepoch')
              WHERE id = 1",
        )
        .bind(&normalized_email)
        .bind(expires_at_ms / 1000)
        .execute(&mut conn)
        .await
        .map_err(|error| format!("Could not activate the subscription: {error}"))?;
    }

    read_subscription_state(&mut conn).await
}

/// Remaining prepaid AI credit for the UI.
#[tauri::command]
async fn get_wallet_state(app: tauri::AppHandle) -> Result<WalletState, String> {
    let mut conn = connect_studio_db(&app).await?;
    read_wallet(&mut conn).await
}

/// Deduct one minute of credit. Called only while the AI is recording.
#[tauri::command]
async fn consume_wallet_minute(app: tauri::AppHandle) -> Result<WalletState, String> {
    let mut conn = connect_studio_db(&app).await?;
    ensure_wallet(&mut conn).await?;

    sqlx::query(
        "UPDATE wallet
            SET total_minutes_used = CASE
                WHEN total_minutes_used < total_minutes_purchased
                THEN total_minutes_used + 1
                ELSE total_minutes_used
            END
          WHERE id = 1",
    )
    .execute(&mut conn)
    .await
    .map_err(|error| format!("Could not update the wallet: {error}"))?;

    read_wallet(&mut conn).await
}

#[tauri::command]
async fn list_installed_translations(
    app: tauri::AppHandle,
) -> Result<Vec<InstalledTranslation>, String> {
    let mut conn = connect_bible_db(&app).await?;
    ensure_translation_tables(&mut conn).await?;

    let rows = sqlx::query(
        "SELECT id, name, COALESCE(short_name, id) AS short_name,
                COALESCE(language, 'English') AS language, verse_count, installed_at
           FROM translations
          WHERE verse_count > 0
          ORDER BY short_name, name",
    )
    .fetch_all(&mut conn)
    .await
    .map_err(|error| format!("Could not read installed translations: {error}"))?;

    let mut translations: Vec<InstalledTranslation> = rows
        .into_iter()
        .map(|row| InstalledTranslation {
            id: row.get::<String, _>("id"),
            name: row.get::<String, _>("name"),
            short_name: row.get::<String, _>("short_name"),
            language: row.get::<String, _>("language"),
            verse_count: row.get::<i64, _>("verse_count"),
            installed_at: row.get::<Option<String>, _>("installed_at"),
        })
        .collect();
    sort_installed_translations(&mut translations);
    Ok(translations)
}

/// Resolve the architecture-specific Python engine.  On a universal macOS
/// build both engines are bundled as resources; each slice of the universal
/// binary picks the matching one at runtime.
fn resolve_ai_engine(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let relative = format!("binaries/{AI_ENGINE_BINARY}");
    if let Ok(path) = app.path().resolve(&relative, BaseDirectory::Resource) {
        if path.is_file() {
            return Ok(path);
        }
    }

    // Development builds do not copy resources into the target directory.
    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(AI_ENGINE_BINARY);
    if dev_path.is_file() {
        return Ok(dev_path);
    }

    Err(format!(
        "Could not locate the bundled AI engine ({relative})"
    ))
}

fn engine_log_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("logs").join("zoe-engine.log"))
}

/// Append a timestamped line to the engine log, rotating at 2 MB.  In a
/// packaged build stderr is invisible, so this file is the only way to see why
/// the sidecar failed on a user's machine.
fn write_engine_log(path: Option<&Path>, message: &str) {
    let Some(path) = path else {
        return;
    };

    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
    }

    if let Ok(metadata) = std::fs::metadata(path) {
        if metadata.len() > 2 * 1024 * 1024 {
            let _ = std::fs::rename(path, path.with_extension("log.1"));
        }
    }

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        let _ = writeln!(file, "[{stamp}] {message}");
    }
}

fn record_engine_output(log_path: Option<&Path>, line: &[u8]) {
    let text = String::from_utf8_lossy(line);
    let text = text.trim_end();
    if text.is_empty() {
        return;
    }
    eprintln!("[zoe-engine] {text}");
    write_engine_log(log_path, text);
}

fn start_ai_engine(
    app: &tauri::AppHandle,
    bible_db: Option<&Path>,
    log_path: Option<&Path>,
) -> Result<(tauri::async_runtime::Receiver<CommandEvent>, CommandChild), String> {
    let engine = resolve_ai_engine(app)?;

    let mut command = app
        .shell()
        .command(engine.clone())
        .args(["--headless", "--quiet"])
        .env("ZOE_HTTP_DISABLED", "1")
        .env("ZOE_WS_PORT", AI_WS_PORT);

    if let Some(api_key) = resolve_deepgram_api_key() {
        command = command.env("DEEPGRAM_API_KEY", api_key);
    }
    if let Ok(ws_url) = std::env::var("ZOE_ASR_WS_URL") {
        let ws_url = ws_url.trim();
        if !ws_url.is_empty() {
            command = command.env("ZOE_ASR_WS_URL", ws_url);
        }
    }
    if let Some(path) = bible_db {
        command = command.env("ZOE_BIBLE_DB", path);
    }

    let (events, child) = command
        .spawn()
        .map_err(|error| format!("Could not start the AI sidecar: {error}"))?;

    write_engine_log(
        log_path,
        &format!("engine started: {}", engine.display()),
    );

    Ok((events, child))
}

/// Keep the Python engine alive for the life of the app.  A crash (for example
/// a PortAudio fault on an unusual audio device) used to leave the UI with no
/// engine and a permanently disabled Record button.
fn supervise_ai_engine(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let log_path = engine_log_path(&app);
        // The paraphrase matcher reads the same database the studio uses. If
        // the copy is unavailable, still start the engine; paraphrase search
        // is disabled but explicit reference detection keeps working.
        let bible_db = copy_bible_database(&app).ok();
        let mut consecutive_failures: u32 = 0;

        write_engine_log(log_path.as_deref(), "--- engine supervisor started ---");

        loop {
            if ENGINE_SHUTTING_DOWN.load(Ordering::SeqCst) {
                break;
            }

            match start_ai_engine(&app, bible_db.as_deref(), log_path.as_deref()) {
                Ok((mut events, child)) => {
                    consecutive_failures = 0;
                    if let Some(state) = app.try_state::<SidecarState>() {
                        if let Ok(mut guard) = state.child.lock() {
                            *guard = Some(child);
                        }
                    }

                    while let Some(event) = events.recv().await {
                        match event {
                            CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                                record_engine_output(log_path.as_deref(), &line);
                            }
                            CommandEvent::Error(error) => {
                                let message = format!("engine error: {error}");
                                eprintln!("[zoe-engine] {message}");
                                write_engine_log(log_path.as_deref(), &message);
                            }
                            CommandEvent::Terminated(payload) => {
                                let message = format!(
                                    "engine exited code={:?} signal={:?}",
                                    payload.code, payload.signal
                                );
                                eprintln!("[zoe-engine] {message}");
                                write_engine_log(log_path.as_deref(), &message);
                                break;
                            }
                            _ => {}
                        }
                    }

                    if let Some(state) = app.try_state::<SidecarState>() {
                        if let Ok(mut guard) = state.child.lock() {
                            *guard = None;
                        }
                    }
                }
                Err(error) => {
                    consecutive_failures = consecutive_failures.saturating_add(1);
                    eprintln!("[zoe-engine] {error}");
                    write_engine_log(log_path.as_deref(), &error);
                }
            }

            if ENGINE_SHUTTING_DOWN.load(Ordering::SeqCst) {
                break;
            }

            let delay = if consecutive_failures == 0 {
                Duration::from_millis(500)
            } else {
                Duration::from_secs(2)
            };
            write_engine_log(
                log_path.as_deref(),
                &format!(
                    "engine stopped unexpectedly; restarting in {} ms",
                    delay.as_millis()
                ),
            );
            tokio::time::sleep(delay).await;
        }

        write_engine_log(log_path.as_deref(), "--- engine supervisor stopped ---");
    });
}

/// Ask the engine to stop the microphone, then terminate it.  A short grace
/// period lets the final VAD segment flush before the process is killed.
fn stop_ai_engine(app: &tauri::AppHandle) {
    ENGINE_SHUTTING_DOWN.store(true, Ordering::SeqCst);
    let log_path = engine_log_path(app);
    write_engine_log(log_path.as_deref(), "application exiting; stopping engine");

    let Some(state) = app.try_state::<SidecarState>() else {
        return;
    };
    let Ok(mut guard) = state.child.lock() else {
        return;
    };
    let Some(mut child) = guard.take() else {
        return;
    };

    let pid = child.pid();
    let _ = child.write(b"STOP_LISTENING\n");

    #[cfg(unix)]
    unsafe {
        libc::kill(pid as libc::pid_t, libc::SIGTERM);
    }

    std::thread::sleep(Duration::from_millis(650));
    let _ = child.kill();
    eprintln!("[zoe-engine] sidecar stopped");
}

#[tauri::command]
fn prepare_bible_database(app: tauri::AppHandle) -> Result<String, String> {
    copy_bible_database(&app).map(|path| path.to_string_lossy().into_owned())
}

/// Operator-requested restart. The supervisor owns the event stream, so killing
/// the child here simply produces a Terminated event and the supervisor starts
/// a fresh engine within its normal 500 ms restart delay.
#[tauri::command]
async fn restart_ai_engine(app: tauri::AppHandle) -> Result<(), String> {
    let log_path = engine_log_path(&app);
    write_engine_log(log_path.as_deref(), "operator requested engine restart");

    let child = {
        let Some(state) = app.try_state::<SidecarState>() else {
            return Err("The engine supervisor is not running.".to_string());
        };
        let Ok(mut guard) = state.child.lock() else {
            return Err("The engine state lock is poisoned.".to_string());
        };
        guard.take()
    };

    let Some(mut child) = child else {
        // The supervisor is already between attempts; let its next start win.
        return Ok(());
    };

    let pid = child.pid();
    let _ = child.write(b"STOP_LISTENING\n");

    #[cfg(unix)]
    unsafe {
        libc::kill(pid as libc::pid_t, libc::SIGTERM);
    }

    tokio::time::sleep(Duration::from_millis(650)).await;
    let _ = child.kill();
    eprintln!("[zoe-engine] sidecar restarted by operator");
    Ok(())
}

fn copy_dir_missing(source: &Path, destination: &Path) -> Result<(), String> {
    std::fs::create_dir_all(destination)
        .map_err(|error| format!("Could not create {}: {error}", destination.display()))?;

    let entries = std::fs::read_dir(source)
        .map_err(|error| format!("Could not read {}: {error}", source.display()))?;

    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not read directory entry: {error}"))?;
        let target = destination.join(entry.file_name());
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect {}: {error}", entry.path().display()))?;

        if file_type.is_dir() {
            copy_dir_missing(&entry.path(), &target)?;
        } else if file_type.is_file() && !target.exists() {
            std::fs::copy(entry.path(), &target).map_err(|error| {
                format!(
                    "Could not copy {} to {}: {error}",
                    entry.path().display(),
                    target.display()
                )
            })?;
        }
    }

    Ok(())
}

/// Preserve slides, songs, media, and the warm Bible database across app
/// identifier changes. Lite Room inherits the previous `com.zoestudio.lite`
/// installation and, before that, the development id.
fn migrate_legacy_studio_data(app: &tauri::AppHandle) -> Result<(), String> {
    let config_root = app
        .path()
        .config_dir()
        .map_err(|error| format!("Could not resolve config directory: {error}"))?;
    let new_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Could not resolve app config directory: {error}"))?;

    if !new_dir.exists() {
        std::fs::create_dir_all(&new_dir)
            .map_err(|error| format!("Could not create app config directory: {error}"))?;
    }

    let mut db_source: Option<PathBuf> = None;

    for legacy_id in ["com.zoestudio.lite", "com.daminathan.zoe-studio-lite"] {
        let old_dir = config_root.join(legacy_id);
        if old_dir == new_dir || !old_dir.is_dir() {
            continue;
        }

        for name in ["studio.db", "bible.db"] {
            let source = old_dir.join(name);
            let destination = new_dir.join(name);
            if source.is_file() && !destination.exists() {
                std::fs::copy(&source, &destination).map_err(|error| {
                    format!("Could not migrate {}: {error}", source.display())
                })?;
                if name == "studio.db" {
                    db_source = Some(old_dir.clone());
                }
            }
        }

        let old_media = old_dir.join("media");
        if old_media.is_dir() {
            copy_dir_missing(&old_media, &new_dir.join("media"))?;
        }

        eprintln!(
            "[migrate] checked legacy studio data in {}",
            old_dir.display()
        );
    }

    if let Some(old_dir) = db_source {
        let old_media = old_dir.join("media");
        let new_media = new_dir.join("media");
        if old_media.is_dir() {
            let old_prefix = old_media.to_string_lossy().into_owned();
            let new_prefix = new_media.to_string_lossy().into_owned();
            let studio_db = new_dir.join("studio.db");

            tauri::async_runtime::block_on(async move {
                let options = SqliteConnectOptions::new()
                    .filename(&studio_db)
                    .create_if_missing(false)
                    .busy_timeout(Duration::from_secs(30));
                let Ok(mut conn) = SqliteConnection::connect_with(&options).await else {
                    return;
                };
                if ensure_studio_tables(&mut conn).await.is_err() {
                    return;
                }
                let _ = sqlx::query(
                    "UPDATE slides
                        SET media_path = replace(media_path, ?1, ?2)
                      WHERE instr(media_path, ?1) > 0",
                )
                .bind(&old_prefix)
                .bind(&new_prefix)
                .execute(&mut conn)
                .await;
            });
        }
    }

    Ok(())
}

fn reveal_main_window(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_min_size(Some(tauri::Size::Logical(
            tauri::LogicalSize::new(1180.0, 720.0),
        )));
        let _ = main.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            1280.0, 760.0,
        )));
        let _ = main.center();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// The splash stays up until the operator presses Continue, so the app never
/// appears behind their back. This opens the main window and closes the splash.
#[tauri::command]
fn continue_from_splash(app: tauri::AppHandle) {
    reveal_main_window(&app);
    if let Some(splash) = app.get_webview_window("splash") {
        let _ = splash.close();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            prepare_bible_database,
            list_installed_translations,
            smart_search,
            get_all_slides,
            create_slide,
            update_slide,
            delete_slide,
            import_slide_media,
            delete_slide_media,
            get_all_songs,
            create_song,
            update_song,
            delete_song,
            get_subscription_state,
            set_subscription_email,
            activate_subscription,
            get_wallet_state,
            consume_wallet_minute,
            restart_ai_engine,
            continue_from_splash
        ])
        .setup(|app| {
            // The main React window loads at splash size behind the always-on-
            // top splash. Keeping it visible prevents WKWebView from
            // suspending the webview while the splash waits for Continue.
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.show();
            }
            if let Some(splash) = app.get_webview_window("splash") {
                let _ = splash.show();
                let _ = splash.set_focus();
            }

            // Carry validation data across the identifier change. The splash
            // is already visible, so this work stays hidden from the operator.
            if let Err(error) = migrate_legacy_studio_data(app.handle()) {
                eprintln!("[migrate] {error}");
            }

            // Keep the borderless projector hidden until Present explicitly
            // shows it; it is switched to fullscreen at that point.
            if let Some(projector) = app.get_webview_window("projector") {
                let _ = projector.hide();
            }

            // Install the bundled database before the webview opens it.  On a
            // first launch this copies the multi-translation SQLite library
            // and avoids racing the SQL plugin and the installed-version list.
            match copy_bible_database(app.handle()) {
                Ok(path) => eprintln!("[bible] database ready at {}", path.display()),
                Err(error) => eprintln!("[bible] {error}"),
            }

            app.manage(SidecarState {
                child: Mutex::new(None),
            });

            // Warm the FTS index for the default translation in the
            // background so the first semantic search is already fast.
            let search_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(mut conn) = connect_bible_db(&search_app).await {
                    if let Err(error) = ensure_fts(&mut conn, "eng-kjv2006").await {
                        eprintln!("[smart-search] {error}");
                    }
                }
            });

            // Start the engine under a supervisor so an unexpected crash is
            // recovered automatically instead of leaving Record disabled.
            supervise_ai_engine(app.handle().clone());

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            stop_ai_engine(app_handle);
        }
    });
}

#[cfg(test)]
mod translation_order_tests {
    use super::{sort_installed_translations, InstalledTranslation};

    fn translation(short_name: &str, name: &str) -> InstalledTranslation {
        InstalledTranslation {
            id: short_name.to_lowercase(),
            name: name.to_string(),
            short_name: short_name.to_string(),
            language: "English".to_string(),
            verse_count: 31102,
            installed_at: None,
        }
    }

    #[test]
    fn orders_curated_priority_then_alphabetical() {
        let mut rows = vec![
            translation("WEB", "World English Bible"),
            translation("ASV", "American Standard Version"),
            translation("MSG", "The Message"),
            translation("NIV", "New International Version"),
            translation("KJV", "King James Version"),
            translation("NLT", "New Living Translation"),
            translation("NKJV", "New King James Version"),
            translation("BBE", "Bible in Basic English"),
        ];

        sort_installed_translations(&mut rows);

        let order: Vec<&str> =
            rows.iter().map(|row| row.short_name.as_str()).collect();
        assert_eq!(
            order,
            vec!["KJV", "NKJV", "NLT", "NIV", "MSG", "ASV", "BBE", "WEB"]
        );
    }

    #[test]
    fn priority_match_is_case_insensitive() {
        let mut rows = vec![
            translation("asv", "American Standard Version"),
            translation("kjv", "King James Version"),
        ];
        sort_installed_translations(&mut rows);
        assert_eq!(rows[0].short_name, "kjv");
    }
}

#[cfg(test)]
mod smart_search_tests {
    use super::{
        compact_digit_candidates, fetch_chapter, parse_compact_reference,
        parse_reference, CANONICAL_BOOKS,
    };

    #[test]
    fn parses_abbreviated_corinthians() {
        let parsed = parse_reference("1 cor 5 17").expect("reference");
        assert_eq!(parsed.book, "1 Corinthians");
        assert_eq!(parsed.chapter, 5);
        assert_eq!(parsed.verse, Some(17));
    }

    #[test]
    fn parses_written_reference() {
        let parsed = parse_reference("Genesis 1:9").expect("reference");
        assert_eq!(parsed.book, "Genesis");
        assert_eq!(parsed.chapter, 1);
        assert_eq!(parsed.verse, Some(9));
    }

    #[test]
    fn bare_book_defaults_to_chapter_one() {
        let parsed = parse_reference("genesis").expect("reference");
        assert_eq!(parsed.book, "Genesis");
        assert_eq!(parsed.chapter, 1);
        assert_eq!(parsed.verse, Some(1));
    }

    #[test]
    fn chapter_only_reference_defaults_to_first_verse() {
        let parsed = parse_reference("1 samuel 1").expect("reference");
        assert_eq!(parsed.book, "1 Samuel");
        assert_eq!(parsed.chapter, 1);
        assert_eq!(parsed.verse, Some(1));
    }

    #[test]
    fn repairs_five_corinthians() {
        let parsed = parse_reference("5 cor 5 17").expect("reference");
        assert_eq!(parsed.book, "2 Corinthians");
        assert_eq!(parsed.verse, Some(17));
    }

    #[test]
    fn parses_compact_references() {
        let parsed = parse_compact_reference("jn316").expect("compact");
        assert_eq!(parsed.book, "John");
        let candidates = compact_digit_candidates(&parsed.digits);
        assert_eq!(candidates[0], (3, Some(16)));

        let parsed = parse_compact_reference("exo38").expect("compact");
        assert_eq!(parsed.book, "Exodus");
        assert_eq!(compact_digit_candidates(&parsed.digits)[0], (3, Some(8)));

        let parsed = parse_compact_reference("rev2210").expect("compact");
        assert_eq!(parsed.book, "Revelation");
        assert_eq!(compact_digit_candidates(&parsed.digits)[0], (22, Some(10)));

        let parsed = parse_compact_reference("1cor5117").expect("compact");
        assert_eq!(parsed.book, "1 Corinthians");
    }

    #[test]
    fn quote_is_not_a_reference() {
        assert!(parse_reference("the lord is my shepherd").is_none());
    }

    #[test]
    fn parses_spoken_deepgram_formats() {
        let parsed =
            parse_reference("book of Genesis one verse four").expect("reference");
        assert_eq!(parsed.book, "Genesis");
        assert_eq!(parsed.chapter, 1);
        assert_eq!(parsed.verse, Some(4));

        let parsed = parse_reference(
            "the book of Matthew chapter four one to chapter four verse eight",
        )
        .expect("reference");
        assert_eq!(parsed.book, "Matthew");
        assert_eq!(parsed.chapter, 4);
        assert_eq!(parsed.verse, Some(8));

        let parsed = parse_reference(
            "Turn with me to First Corinthians chapter five verse seventeen.",
        )
        .expect("reference");
        assert_eq!(parsed.book, "1 Corinthians");
        assert_eq!(parsed.chapter, 5);
        assert_eq!(parsed.verse, Some(17));

        let parsed =
            parse_reference("John ch 3 vs 16").expect("reference");
        assert_eq!(parsed.book, "John");
        assert_eq!(parsed.chapter, 3);
        assert_eq!(parsed.verse, Some(16));
    }

    #[test]
    fn recovers_fuzzy_deepgram_book_names() {
        let parsed =
            parse_reference("leukogenesis one verse four").expect("reference");
        assert_eq!(parsed.book, "Genesis");
        assert_eq!(parsed.chapter, 1);
        assert_eq!(parsed.verse, Some(4));

        let parsed =
            parse_reference("mathews chapter five verse three").expect("reference");
        assert_eq!(parsed.book, "Matthew");
        assert_eq!(parsed.chapter, 5);
        assert_eq!(parsed.verse, Some(3));

        let first_sentence = "So let's open our bible to the book of Matthew chapter four One to chapter four verse eight.";
        let parsed = parse_reference(first_sentence).expect("Matthew");
        assert_eq!(parsed.book, "Matthew");
        assert_eq!(parsed.chapter, 4);
        assert_eq!(parsed.verse, Some(8));

        let second_sentence = "Let's look now back to the leukogenesis one verse four.";
        let parsed = parse_reference(second_sentence).expect("Genesis");
        assert_eq!(parsed.book, "Genesis");
        assert_eq!(parsed.chapter, 1);
        assert_eq!(parsed.verse, Some(4));
    }

    #[test]
    fn parses_multi_word_book_alias() {
        let parsed = parse_reference("song of songs 2:1").expect("reference");
        assert_eq!(parsed.book, "Song of Solomon");
    }

    #[test]
    fn parses_thessalonians_abbreviations() {
        for input in [
            "1 th 1 1",
            "1 thes 1 1",
            "1 thess 1 1",
            "1 thessalonians 1 1",
        ] {
            let parsed =
                parse_reference(input).unwrap_or_else(|| panic!("{input}"));
            assert_eq!(parsed.book, "1 Thessalonians", "{input}");
            assert_eq!(parsed.chapter, 1, "{input}");
            assert_eq!(parsed.verse, Some(1), "{input}");
        }
    }

    #[test]
    fn parses_song_of_solomon_abbreviations() {
        for input in [
            "song 1 1",
            "sos 1 1",
            "song of sol 1 1",
            "song of solomon 1 1",
            "canticles 1 1",
            "cant 1 1",
        ] {
            let parsed =
                parse_reference(input).unwrap_or_else(|| panic!("{input}"));
            assert_eq!(parsed.book, "Song of Solomon", "{input}");
            assert_eq!(parsed.chapter, 1, "{input}");
            assert_eq!(parsed.verse, Some(1), "{input}");
        }
    }

    #[test]
    fn distinguishes_philippians_and_philemon() {
        let philippians = parse_reference("phil 1 1").expect("Philippians");
        assert_eq!(philippians.book, "Philippians");

        let philemon = parse_reference("phile 1 1").expect("Philemon");
        assert_eq!(philemon.book, "Philemon");
    }

    #[test]
    fn parses_revelation_last_verse() {
        let parsed = parse_reference("rev 22 21").expect("Revelation 22:21");
        assert_eq!(parsed.book, "Revelation");
        assert_eq!(parsed.chapter, 22);
        assert_eq!(parsed.verse, Some(21));
    }

    #[test]
    fn parser_targets_exist_in_bundled_database() {
        tauri::async_runtime::block_on(async {
            use sqlx::sqlite::SqliteConnectOptions;
            use sqlx::{Connection, Row};

            let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join("bible.db");
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .read_only(true);
            let mut conn = sqlx::SqliteConnection::connect_with(&options)
                .await
                .expect("open bundled bible.db");

            let targets = [
                ("1 th 1 1", "1 Thessalonians", 1, 1),
                ("1 thes 1 1", "1 Thessalonians", 1, 1),
                ("1 thess 1 1", "1 Thessalonians", 1, 1),
                ("1 thessalonians 1 1", "1 Thessalonians", 1, 1),
                ("song of sol 1 1", "Song of Solomon", 1, 1),
                ("phil 1 1", "Philippians", 1, 1),
                ("phile 1 1", "Philemon", 1, 1),
                ("rev 22 21", "Revelation", 22, 21),
            ];

            for (input, book, chapter, verse) in targets {
                let parsed =
                    parse_reference(input).unwrap_or_else(|| panic!("{input}"));
                assert_eq!(parsed.book, book, "{input}");
                assert_eq!(parsed.chapter, chapter, "{input}");
                assert_eq!(parsed.verse, Some(verse), "{input}");

                let row = sqlx::query(
                    "SELECT text FROM verses \
                     WHERE translation = ? AND book = ? COLLATE NOCASE \
                       AND chapter = ? AND verse = ?",
                )
                .bind("eng-kjv2006")
                .bind(book)
                .bind(chapter)
                .bind(verse)
                .fetch_optional(&mut conn)
                .await
                .unwrap_or_else(|error| panic!("{input}: {error}"));

                assert!(row.is_some(), "missing verse for {input}");
                let text: String = row.expect("verse row").get("text");
                assert!(!text.trim().is_empty(), "empty text for {input}");
            }
        });
    }

    #[test]
    fn bundled_database_ships_only_complete_and_case_insensitive() {
        tauri::async_runtime::block_on(async {
            use sqlx::sqlite::SqliteConnectOptions;
            use sqlx::Connection;

            let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join("bible.db");
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .read_only(true);
            let mut conn = sqlx::SqliteConnection::connect_with(&options)
                .await
                .expect("open bundled bible.db");

            let translations: Vec<String> =
                sqlx::query_scalar("SELECT id FROM translations ORDER BY id")
                    .fetch_all(&mut conn)
                    .await
                    .expect("read translations");
            assert_eq!(
                translations.len(),
                29,
                "the bundle must contain only complete Bibles"
            );

            let spots = [
                ("Genesis", 1, 1),
                ("1 Thessalonians", 1, 1),
                ("Song of Solomon", 1, 1),
                ("Revelation", 22, 21),
            ];

            for translation in &translations {
                for book in CANONICAL_BOOKS {
                    let exists: Option<i64> = sqlx::query_scalar(
                        "SELECT 1 FROM verses \
                         WHERE translation = ? AND book = ? COLLATE NOCASE \
                           AND chapter = 1 LIMIT 1",
                    )
                    .bind(translation)
                    .bind(book)
                    .fetch_optional(&mut conn)
                    .await
                    .unwrap_or_else(|error| {
                        panic!("{translation}/{book}: {error}")
                    });
                    assert!(
                        exists.is_some(),
                        "{translation} is missing {book}"
                    );
                }

                for (book, chapter, verse) in spots {
                    let text: Option<String> = sqlx::query_scalar(
                        "SELECT text FROM verses \
                         WHERE translation = ? AND book = ? COLLATE NOCASE \
                           AND chapter = ? AND verse = ?",
                    )
                    .bind(translation)
                    .bind(book)
                    .bind(chapter)
                    .bind(verse)
                    .fetch_optional(&mut conn)
                    .await
                    .unwrap_or_else(|error| {
                        panic!("{translation} {book} {chapter}:{verse}: {error}")
                    });
                    assert!(
                        text.is_some_and(|text| !text.trim().is_empty()),
                        "{translation} is missing {book} {chapter}:{verse}"
                    );
                }
            }

            // Lowercase book names must resolve through the production query.
            let rows = fetch_chapter(
                &mut conn,
                "eng-kjv2006",
                "song of solomon",
                1,
            )
            .await
            .expect("lowercase chapter lookup");
            assert!(rows.iter().any(|row| {
                row.book == "Song of Solomon" && row.verse == 1
            }));
        });
    }
}

#[cfg(test)]
mod smart_search_fts_tests {
    use super::search_verse_text;
    use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
    use sqlx::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn fts5_search_returns_best_verse() {
        tauri::async_runtime::block_on(async {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "zoe-smart-search-{}-{stamp}.db",
                std::process::id()
            ));
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .create_if_missing(true);
            let mut conn = SqliteConnection::connect_with(&options)
                .await
                .expect("open temp db");

            sqlx::query(
                "CREATE TABLE verses (
                    translation TEXT, book TEXT, chapter INTEGER,
                    verse INTEGER, text TEXT
                )",
            )
            .execute(&mut conn)
            .await
            .expect("create verses");

            for (book, chapter, verse, text) in [
                ("Psalms", 23, 1, "The LORD is my shepherd; I shall not want."),
                ("John", 3, 16, "For God so loved the world, that he gave his only begotten Son."),
                ("Genesis", 1, 1, "In the beginning God created the heaven and the earth."),
            ] {
                sqlx::query(
                    "INSERT INTO verses(translation, book, chapter, verse, text)
                     VALUES('eng-kjv2006', ?, ?, ?, ?)",
                )
                .bind(book)
                .bind(chapter)
                .bind(verse)
                .bind(text)
                .execute(&mut conn)
                .await
                .expect("insert verse");
            }

            let best = search_verse_text(
                &mut conn,
                "eng-kjv2006",
                "the lord is my shepherd",
            )
            .await
            .expect("fts search")
            .expect("match");
            assert_eq!(best.book, "Psalms");
            assert_eq!(best.chapter, 23);
            assert_eq!(best.verse, 1);

            let _ = conn.close().await;
            let _ = std::fs::remove_file(path);
        });
    }
}

#[cfg(test)]
mod compact_search_tests {
    use super::{
        parse_compact_reference, parse_military_reference, parse_reference,
        resolve_compact_reference, resolve_explicit_verse,
        resolve_parsed_reference, SmartSearchResult,
    };
    use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
    use sqlx::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    async fn temp_db() -> (SqliteConnection, std::path::PathBuf) {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "zoe-compact-search-{}-{stamp}.db",
            std::process::id()
        ));
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open temp db");

        sqlx::query(
            "CREATE TABLE verses (
                translation TEXT, book TEXT, chapter INTEGER,
                verse INTEGER, text TEXT
            )",
        )
        .execute(&mut conn)
        .await
        .expect("create verses");

        for (book, chapter, verse, text) in [
            ("John", 3, 16, "For God so loved the world."),
            ("Exodus", 3, 8, "And he said, Draw not nigh hither."),
            ("Revelation", 22, 10, "Seal not the sayings of the prophecy."),
            ("Revelation", 17, 4, "And the woman was arrayed in purple."),
            ("Revelation", 2, 10, "Fear none of those things which thou shalt suffer."),
            ("Revelation", 20, 10, "And the devil that deceived them was cast into the lake."),
            ("1 Corinthians", 2, 2, "For I determined not to know any thing among you."),
            ("1 Corinthians", 5, 13, "Therefore put away from among yourselves."),
            ("2 Corinthians", 5, 17, "Therefore if any man be in Christ."),
            ("Matthew", 5, 1, "And seeing the multitudes, he went up into a mountain."),
            ("Psalms", 10, 9, "He lieth in wait secretly as a lion in his den."),
            ("1 Peter", 2, 10, "Which in time past were not a people."),
        ] {
            sqlx::query(
                "INSERT INTO verses(translation, book, chapter, verse, text)
                 VALUES('eng-kjv2006', ?, ?, ?, ?)",
            )
            .bind(book)
            .bind(chapter)
            .bind(verse)
            .bind(text)
            .execute(&mut conn)
            .await
            .expect("insert verse");
        }
        (conn, path)
    }

    async fn resolve(
        conn: &mut SqliteConnection,
        query: &str,
    ) -> SmartSearchResult {
        let compact = parse_compact_reference(query).expect("compact reference");
        resolve_compact_reference(conn, "eng-kjv2006", compact)
            .await
            .expect("resolve")
    }

    #[test]
    fn resolves_type_to_live_references() {
        tauri::async_runtime::block_on(async {
            let (mut conn, path) = temp_db().await;
            for (query, reference) in [
                ("jn316", "John 3:16"),
                ("joh316", "John 3:16"),
                ("exo38", "Exodus 3:8"),
                ("rev2210", "Revelation 22:10"),
                ("rev174", "Revelation 17:4"),
                ("rev2010", "Revelation 20:10"),
                ("1cor22", "1 Corinthians 2:2"),
                ("2cor517", "2 Corinthians 5:17"),
                ("mat51", "Matthew 5:1"),
            ] {
                let result = resolve(&mut conn, query).await;
                assert_eq!(result.kind, "direct", "{query}");
                assert_eq!(result.reference, reference);
                assert!(result.verse.is_some(), "{query}");
            }

            let missing = resolve(&mut conn, "1cor517").await;
            assert_eq!(missing.kind, "missing");
            let _ = conn.close().await;
            let _ = std::fs::remove_file(path);
        });
    }

    #[test]
    fn parsed_reference_with_missing_verse_reports_missing() {
        tauri::async_runtime::block_on(async {
            let (mut conn, path) = temp_db().await;
            // 1 Corinthians 5 has no verse 17, even though 2 Corinthians 5:17
            // exists in the same database. The operator must get a clear
            // "missing" result rather than a wrong-book fallback.
            let parsed =
                parse_reference("1 cor 5 17").expect("parsed reference");
            let result = resolve_parsed_reference(
                &mut conn,
                "eng-kjv2006",
                parsed,
            )
            .await
            .expect("resolve parsed reference");
            assert_eq!(result.kind, "missing");
            assert_eq!(result.reference, "1 Corinthians 5:17");
            assert_eq!(result.verse, None);
            assert_eq!(result.missing_verse, Some(17));
            assert_eq!(result.book, "1 Corinthians");
            assert_eq!(result.chapter, 5);
            let _ = conn.close().await;
            let _ = std::fs::remove_file(path);
        });
    }

    #[test]
    fn resolves_military_fast_format() {
        tauri::async_runtime::block_on(async {
            let (mut conn, path) = temp_db().await;
            for (query, reference) in [
                ("REV22 10", "Revelation 22:10"),
                ("PSA10 9", "Psalms 10:9"),
                ("1PET2 10", "1 Peter 2:10"),
            ] {
                let (book, chapter, verse) =
                    parse_military_reference(query).expect("military reference");
                let result = resolve_explicit_verse(
                    &mut conn,
                    "eng-kjv2006",
                    &book,
                    chapter,
                    verse,
                )
                .await
                .expect("resolve military");
                assert_eq!(result.kind, "direct", "{query}");
                assert_eq!(result.reference, reference);
            }

            let (book, chapter, verse) =
                parse_military_reference("REV22 999").expect("military reference");
            let missing = resolve_explicit_verse(
                &mut conn,
                "eng-kjv2006",
                &book,
                chapter,
                verse,
            )
            .await
            .expect("resolve missing");
            assert_eq!(missing.kind, "missing");

            let _ = conn.close().await;
            let _ = std::fs::remove_file(path);
        });
    }
}

#[cfg(test)]
mod studio_db_tests {
    use super::{copy_slide_media, ensure_studio_tables, safe_media_stem};
    use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
    use sqlx::{Connection, Row};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn slide_and_song_tables_support_crud() {
        tauri::async_runtime::block_on(async {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "zoe-studio-{}-{stamp}.db",
                std::process::id()
            ));
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .create_if_missing(true);
            let mut conn = SqliteConnection::connect_with(&options)
                .await
                .expect("open temp db");

            ensure_studio_tables(&mut conn).await.expect("create tables");

            sqlx::query(
                "INSERT INTO slides (title, content, background_color, document, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .bind("Welcome to Church")
            .bind("Sunday Service\n10:00 AM")
            .bind("#1a2338")
            .bind(r#"{"version":1,"slides":[]}"#)
            .bind("2026-01-01T10:00:00.000Z")
            .execute(&mut conn)
            .await
            .expect("insert slide");

            let slide_id: i64 = sqlx::query_scalar("SELECT last_insert_rowid()")
                .fetch_one(&mut conn)
                .await
                .expect("slide id");
            let slide = sqlx::query(
                "SELECT title, content, background_color, document, updated_at
                   FROM slides WHERE id = ?1",
            )
            .bind(slide_id)
            .fetch_one(&mut conn)
            .await
            .expect("select slide");
            assert_eq!(slide.get::<String, _>("title"), "Welcome to Church");
            assert_eq!(
                slide.get::<String, _>("background_color"),
                "#1a2338"
            );
            assert_eq!(
                slide.get::<String, _>("document"),
                r#"{"version":1,"slides":[]}"#
            );
            assert_eq!(
                slide.get::<String, _>("updated_at"),
                "2026-01-01T10:00:00.000Z"
            );

            sqlx::query(
                "UPDATE slides
                    SET title = ?1, content = ?2, background_color = ?3,
                        document = ?4, updated_at = ?5
                  WHERE id = ?6",
            )
            .bind("Announcements")
            .bind("Youth night Friday")
            .bind("#111f21")
            .bind(r#"{"version":1,"slides":[{"id":"s1"}]}"#)
            .bind("2026-01-02T10:00:00.000Z")
            .bind(slide_id)
            .execute(&mut conn)
            .await
            .expect("update slide");
            let title: String =
                sqlx::query_scalar("SELECT title FROM slides WHERE id = ?1")
                    .bind(slide_id)
                    .fetch_one(&mut conn)
                    .await
                    .expect("updated slide");
            assert_eq!(title, "Announcements");
            let updated = sqlx::query(
                "SELECT document, updated_at FROM slides WHERE id = ?1",
            )
            .bind(slide_id)
            .fetch_one(&mut conn)
            .await
            .expect("updated slide document");
            assert_eq!(
                updated.get::<String, _>("document"),
                r#"{"version":1,"slides":[{"id":"s1"}]}"#
            );
            assert_eq!(
                updated.get::<String, _>("updated_at"),
                "2026-01-02T10:00:00.000Z"
            );

            sqlx::query("DELETE FROM slides WHERE id = ?1")
                .bind(slide_id)
                .execute(&mut conn)
                .await
                .expect("delete slide");

            sqlx::query(
                "INSERT INTO songs (title, author, lyrics)
                 VALUES (?1, ?2, ?3)",
            )
            .bind("Amazing Grace")
            .bind("John Newton")
            .bind("Amazing grace, how sweet the sound\nThat saved a wretch like me")
            .execute(&mut conn)
            .await
            .expect("insert song");

            let song_id: i64 = sqlx::query_scalar("SELECT last_insert_rowid()")
                .fetch_one(&mut conn)
                .await
                .expect("song id");
            let song = sqlx::query(
                "SELECT title, author, lyrics FROM songs WHERE id = ?1",
            )
            .bind(song_id)
            .fetch_one(&mut conn)
            .await
            .expect("select song");
            assert_eq!(song.get::<String, _>("title"), "Amazing Grace");
            assert_eq!(song.get::<String, _>("author"), "John Newton");
            assert!(song
                .get::<String, _>("lyrics")
                .contains("That saved a wretch like me"));

            sqlx::query(
                "UPDATE songs
                    SET title = ?1, author = ?2, lyrics = ?3
                  WHERE id = ?4",
            )
            .bind("Great Is Thy Faithfulness")
            .bind("Thomas Chisholm")
            .bind("Great is thy faithfulness")
            .bind(song_id)
            .execute(&mut conn)
            .await
            .expect("update song");

            let updated_title: String =
                sqlx::query_scalar("SELECT title FROM songs WHERE id = ?1")
                    .bind(song_id)
                    .fetch_one(&mut conn)
                    .await
                    .expect("updated song");
            assert_eq!(updated_title, "Great Is Thy Faithfulness");

            sqlx::query("DELETE FROM songs WHERE id = ?1")
                .bind(song_id)
                .execute(&mut conn)
                .await
                .expect("delete song");

            let slides: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM slides")
                .fetch_one(&mut conn)
                .await
                .expect("slide count");
            let songs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM songs")
                .fetch_one(&mut conn)
                .await
                .expect("song count");
            assert_eq!((slides, songs), (0, 0));

            let _ = conn.close().await;
            let _ = std::fs::remove_file(path);
        });
    }

    #[test]
    fn adds_media_columns_to_existing_slides_table() {
        tauri::async_runtime::block_on(async {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "zoe-studio-migrate-{}-{stamp}.db",
                std::process::id()
            ));
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .create_if_missing(true);
            let mut conn = SqliteConnection::connect_with(&options)
                .await
                .expect("open temp db");

            sqlx::query(
                "CREATE TABLE slides (
                    id INTEGER PRIMARY KEY,
                    title TEXT NOT NULL DEFAULT '',
                    content TEXT NOT NULL DEFAULT '',
                    background_color TEXT NOT NULL DEFAULT '#101014'
                )",
            )
            .execute(&mut conn)
            .await
            .expect("create old slides table");
            sqlx::query(
                "INSERT INTO slides (title, content, background_color)
                 VALUES ('Existing slide', 'Body', '#111f21')",
            )
            .execute(&mut conn)
            .await
            .expect("insert old slide");

            ensure_studio_tables(&mut conn)
                .await
                .expect("migrate tables");

            let columns = sqlx::query("PRAGMA table_info(slides)")
                .fetch_all(&mut conn)
                .await
                .expect("read columns");
            let names: Vec<String> = columns
                .iter()
                .map(|row| row.get::<String, _>("name"))
                .collect();
            assert!(names.contains(&"media_path".to_string()));
            assert!(names.contains(&"media_type".to_string()));
            assert!(names.contains(&"media_name".to_string()));
            assert!(names.contains(&"document".to_string()));
            assert!(names.contains(&"updated_at".to_string()));

            let row = sqlx::query(
                "SELECT title, media_path, media_type, media_name, document, updated_at
                   FROM slides LIMIT 1",
            )
            .fetch_one(&mut conn)
            .await
            .expect("read migrated slide");
            assert_eq!(row.get::<String, _>("title"), "Existing slide");
            assert_eq!(row.get::<String, _>("media_path"), "");
            assert_eq!(row.get::<String, _>("media_type"), "");
            assert_eq!(row.get::<String, _>("media_name"), "");
            assert_eq!(row.get::<String, _>("document"), "");
            assert_eq!(row.get::<String, _>("updated_at"), "");

            let _ = conn.close().await;
            let _ = std::fs::remove_file(path);
        });
    }

    #[test]
    fn sanitizes_media_stems() {
        assert_eq!(
            safe_media_stem("Smooth Editorial Ad 16-9"),
            "smooth-editorial-ad-16-9"
        );
        assert_eq!(safe_media_stem("  !!!  "), "media");
        assert_eq!(safe_media_stem("logo_2"), "logo_2");
    }

    #[test]
    fn copies_supported_media_and_rejects_unknown_extensions() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "zoe-media-{}-{stamp}",
            std::process::id()
        ));
        let media_dir = root.join("media");
        std::fs::create_dir_all(&media_dir).expect("create media dir");

        let source = root.join("My Church Slide.PNG");
        std::fs::write(&source, b"fake png bytes").expect("write image");

        let media = copy_slide_media(&source, &media_dir).expect("copy image");
        assert_eq!(media.media_type, "image");
        assert_eq!(media.name, "My Church Slide.PNG");
        assert!(std::path::Path::new(&media.path).is_file());
        assert_eq!(
            std::fs::read(&media.path).expect("read copy"),
            b"fake png bytes"
        );

        let unsupported = root.join("notes.txt");
        std::fs::write(&unsupported, b"text").expect("write text");
        assert!(copy_slide_media(&unsupported, &media_dir).is_err());

        let _ = std::fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod activation_tests {
    use super::*;
    use base64::Engine;

    fn make_token(email: &str, expires_at_ms: i64) -> String {
        let sig = activation_hash(email, expires_at_ms);
        let payload = serde_json::json!({
            "email": email,
            "expires_at": expires_at_ms,
            "sig": sig,
        });
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&payload).unwrap())
    }

    fn now_ms() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    }

    #[test]
    fn accepts_token_for_matching_email() {
        let expires_at = now_ms() + 30 * 86_400_000;
        let token = make_token("pastor@church.com", expires_at);

        let payload = verify_activation_token(&token, "Pastor@Church.com")
            .expect("token should verify");
        assert_eq!(payload.email, "pastor@church.com");
        assert_eq!(payload.expires_at, Some(expires_at));
    }

    #[test]
    fn rejects_token_for_different_email() {
        let token = make_token("pastor@church.com", now_ms() + 30 * 86_400_000);

        assert_eq!(
            verify_activation_token(&token, "another@church.com").unwrap_err(),
            "email_mismatch"
        );
    }

    #[test]
    fn rejects_tampered_payload() {
        let expires_at = now_ms() + 30 * 86_400_000;
        let token = make_token("pastor@church.com", expires_at);
        let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(token.as_bytes())
            .unwrap();
        let mut payload: serde_json::Value = serde_json::from_slice(&decoded).unwrap();
        payload["expires_at"] = serde_json::json!(now_ms() + 3650 * 86_400_000);
        let tampered = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&payload).unwrap());

        assert_eq!(
            verify_activation_token(&tampered, "pastor@church.com").unwrap_err(),
            "token_invalid"
        );
    }

    #[test]
    fn rejects_expired_token() {
        let token = make_token("pastor@church.com", now_ms() - 86_400_000);

        assert_eq!(
            verify_activation_token(&token, "pastor@church.com").unwrap_err(),
            "token_expired"
        );
    }

    #[test]
    fn accepts_token_signed_by_landing_page() {
        // Generated by zoe-landing with the development fallback secret for
        // pastor@church.com with expires_at = 2000000000000.
        let token = "eyJlbWFpbCI6InBhc3RvckBjaHVyY2guY29tIiwiZXhwaXJlc19hdCI6MjAwMDAwMDAwMDAwMCwic2lnIjoiZjQ5YTJkNzdkNjZhNDI2NDZhZjc1MmRlMWNjODMxMmQ5Y2E4ZDM3OGVjMGU0NzE4MTc1ZWQ5MjI5NjE4MzA1YSJ9";

        let payload = verify_activation_token(token, "pastor@church.com")
            .expect("landing-page token should verify");
        assert_eq!(payload.email, "pastor@church.com");
        assert_eq!(payload.expires_at, Some(2_000_000_000_000));
    }
}

#[cfg(test)]
mod credit_tests {
    use super::*;
    use base64::Engine;

    fn make_credit_token(email: &str, hours: i64, issued_at: i64) -> String {
        let sig = credit_hash(email, hours, issued_at);
        let payload = serde_json::json!({
            "email": email,
            "hours": hours,
            "iat": issued_at,
            "sig": sig,
        });
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&payload).unwrap())
    }

    #[test]
    fn accepts_credit_token_for_matching_email() {
        let token = make_credit_token("pastor@church.com", 2, 1_797_000_000);

        let payload = verify_activation_token(&token, "Pastor@Church.com")
            .expect("credit token should verify");
        assert_eq!(payload.hours, Some(2));
        assert_eq!(payload.iat, Some(1_797_000_000));
    }

    #[test]
    fn rejects_credit_token_with_changed_hours() {
        let token = make_credit_token("pastor@church.com", 2, 1_797_000_000);
        let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(token.as_bytes())
            .unwrap();
        let mut payload: serde_json::Value = serde_json::from_slice(&decoded).unwrap();
        payload["hours"] = serde_json::json!(40);
        let tampered = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&payload).unwrap());

        assert_eq!(
            verify_activation_token(&tampered, "pastor@church.com").unwrap_err(),
            "token_invalid"
        );
    }

    #[test]
    fn rejects_credit_token_for_different_email() {
        let token = make_credit_token("pastor@church.com", 2, 1_797_000_000);

        assert_eq!(
            verify_activation_token(&token, "another@church.com").unwrap_err(),
            "email_mismatch"
        );
    }
}
