use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{Connection, Row};
use tauri::path::BaseDirectory;
use tauri::{Manager, RunEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

const AI_SIDECAR: &str = "zoe-engine-bin";
const AI_WS_PORT: &str = "17893";

static BIBLE_DB_INSTALL_LOCK: Mutex<()> = Mutex::new(());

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
            let changed_size = source_meta.len() != destination_meta.len();
            match (source_modified, destination_modified) {
                (Some(source_time), Some(destination_time)) => {
                    changed_size || source_time > destination_time
                }
                _ => changed_size,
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
    }

    Ok(())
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
          ORDER BY
            CASE WHEN short_name = 'KJV' THEN 0 ELSE 1 END,
            short_name,
            name",
    )
    .fetch_all(&mut conn)
    .await
    .map_err(|error| format!("Could not read installed translations: {error}"))?;

    Ok(rows
        .into_iter()
        .map(|row| InstalledTranslation {
            id: row.get::<String, _>("id"),
            name: row.get::<String, _>("name"),
            short_name: row.get::<String, _>("short_name"),
            language: row.get::<String, _>("language"),
            verse_count: row.get::<i64, _>("verse_count"),
            installed_at: row.get::<Option<String>, _>("installed_at"),
        })
        .collect())
}

/// Resolve the SenseVoice model root.  In development Tauri copies bundled
/// resources next to the dev executable; source-tree resources are the
/// fallback so `npm run tauri dev` works even before a resource copy.
fn resolve_ai_models(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let candidates = [
        app.path()
            .resolve("resources/models", BaseDirectory::Resource)
            .ok(),
        Some(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join("models"),
        ),
    ];

    for candidate in candidates.into_iter().flatten() {
        if candidate
            .join("sensevoice")
            .join("model.int8.onnx")
            .is_file()
            && candidate.join("vad").join("silero_vad.onnx").is_file()
        {
            return Ok(candidate);
        }
    }

    Err("Could not locate the bundled SenseVoice models".to_string())
}

/// Launch the packaged Python engine.  The engine builds its WebSocket bridge
/// immediately and only touches the microphone after a START_LISTENING
/// command, so app startup stays fast.
fn start_ai_engine(app: &tauri::AppHandle) -> Result<CommandChild, String> {
    let models = resolve_ai_models(app)?;
    // The paraphrase matcher reads the same database the studio uses. If the
    // copy is unavailable, still start the engine; paraphrase search will be
    // disabled but explicit reference detection keeps working.
    let bible_db = copy_bible_database(app).ok();

    let shell = app
        .shell()
        .sidecar(AI_SIDECAR)
        .map_err(|error| format!("Could not resolve the AI sidecar: {error}"))?;

    let mut command = shell
        .args(["--headless", "--quiet"])
        .env("ZOE_SENSEVOICE_MODEL_DIR", &models)
        .env("ZOE_HTTP_DISABLED", "1")
        .env("ZOE_WS_PORT", AI_WS_PORT);

    if let Some(path) = &bible_db {
        command = command.env("ZOE_BIBLE_DB", path);
    }

    let (mut events, child) = command
        .spawn()
        .map_err(|error| format!("Could not start the AI sidecar: {error}"))?;

    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    eprintln!("[zoe-engine] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Stderr(line) => {
                    eprintln!("[zoe-engine] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Error(error) => eprintln!("[zoe-engine] error: {error}"),
                CommandEvent::Terminated(payload) => {
                    eprintln!(
                        "[zoe-engine] exited code={:?} signal={:?}",
                        payload.code, payload.signal
                    );
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(child)
}

/// Ask the engine to stop the microphone, then terminate it.  A short grace
/// period lets the final VAD segment flush before the process is killed.
fn stop_ai_engine(app: &tauri::AppHandle) {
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

/// Return the DeepSeek key provisioned in ``~/.zoe/deepseek.key``.
///
/// The studio uses this once to seed Settings → AI on first launch, so the
/// key never has to be checked into the frontend or the sidecar binary.
#[tauri::command]
fn read_deepseek_key() -> Option<String> {
    let home = std::env::var("HOME").ok()?;
    let path = PathBuf::from(home).join(".zoe").join("deepseek.key");
    let key = std::fs::read_to_string(path).ok()?;
    let key = key.trim().to_string();
    if key.is_empty() {
        None
    } else {
        Some(key)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            prepare_bible_database,
            list_installed_translations,
            read_deepseek_key
        ])
        .setup(|app| {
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

            match start_ai_engine(app.handle()) {
                Ok(child) => {
                    if let Some(state) = app.try_state::<SidecarState>() {
                        if let Ok(mut guard) = state.child.lock() {
                            *guard = Some(child);
                        }
                    }
                    eprintln!("[zoe-engine] sidecar started");
                }
                Err(error) => eprintln!("[zoe-engine] {error}"),
            }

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
