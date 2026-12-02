use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

const MODEL_LIMIT: usize = 8 * 1024 * 1024;
const MODEL_TARGETS: [&str; 10] = [
    "building.city",
    "building.farm",
    "building.sawmill",
    "building.mine",
    "building.weavery",
    "building.port",
    "unit.infantry",
    "unit.wagon",
    "unit.merchant",
    "unit.warship",
];

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    id: String,
    name: String,
    format_version: u32,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    models: BTreeMap<String, Model>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    textures: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    audio: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    rules: BTreeMap<String, f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    scenarios: Vec<serde_json::Value>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Model {
    model: String,
    #[serde(default = "default_scale")]
    scale: f32,
}

fn default_scale() -> f32 {
    1.0
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModEntry {
    key: String,
    source: &'static str,
    manifest: Option<Manifest>,
    problem: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workshop_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModCatalog {
    workshop_available: bool,
    entries: Vec<ModEntry>,
}

fn local_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app.state::<crate::storage::GameStorage>().mods();
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    root.canonicalize().map_err(|error| error.to_string())
}

fn local_item(root: &Path, name: &str) -> Option<PathBuf> {
    if name.is_empty() || matches!(name, "." | "..") || name.contains(['/', '\\', ':']) {
        return None;
    }
    let path = root.join(name).canonicalize().ok()?;
    (path.parent() == Some(root) && path.is_dir()).then_some(path)
}

const TEXTURE_TARGETS: &[&str] = &[
    "terrain.ground",
    "terrain.water",
    "terrain.road",
    "atlas.surface",
    "atlas.desk",
];
const AUDIO_TARGETS: &[&str] = &[
    "city", "grain", "wood", "iron", "cloth", "port", "ship", "unit", "march", "build", "load",
    "delivery", "trade", "recruit", "victory", "defeat", "capture", "battle",
];

fn is_asset_path(path: &str, extension: &str) -> bool {
    path.len() <= 160
        && path.ends_with(extension)
        && path.split('/').all(|part| {
            let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
            !matches!(stem.as_str(), "CON" | "NUL" | "PRN" | "AUX")
                && !(stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.as_bytes()[3].is_ascii_digit())
                && !part.is_empty()
                && !part.starts_with('.')
                && !part.ends_with('.')
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        })
}

fn valid_asset_map(entries: &BTreeMap<String, String>, targets: &[&str], extension: &str) -> bool {
    entries.len() <= targets.len()
        && entries.iter().all(|(target, path)| {
            targets.contains(&target.as_str()) && is_asset_path(path, extension)
        })
}

fn read_asset(root: &Path, path: &str, kind: &str) -> Result<Vec<u8>, &'static str> {
    let limit = if kind == "textures" {
        4 * 1024 * 1024
    } else {
        2 * 1024 * 1024
    };
    let bytes = read_file(root, path, limit).ok_or("asset_unavailable")?;
    let valid = if kind == "textures" {
        bytes.len() >= 33
            && bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR")
            && [16, 20].iter().all(|&offset| {
                (1..=2048).contains(&u32::from_be_bytes(
                    bytes[offset..offset + 4].try_into().unwrap(),
                ))
            })
    } else {
        bytes.len() >= 44
            && bytes.starts_with(b"RIFF")
            && &bytes[8..12] == b"WAVE"
            && u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize == bytes.len() - 8
    };
    valid.then_some(bytes).ok_or("asset_invalid")
}

pub(crate) fn read_file(root: &Path, name: &str, limit: usize) -> Option<Vec<u8>> {
    let path = root.join(name).canonicalize().ok()?;
    if !path.starts_with(root) {
        return None;
    }
    let metadata = path.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > limit as u64 {
        return None;
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    fs::File::open(path)
        .ok()?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= limit).then_some(bytes)
}

fn read_manifest(root: &Path) -> Result<Manifest, &'static str> {
    let bytes = read_file(root, "mod.json", 64 * 1024).ok_or("manifest_missing")?;
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    let manifest: Manifest = serde_json::from_slice(bytes).map_err(|_| "manifest_invalid")?;
    if !matches!(manifest.format_version, 1 | 2) {
        return Err("manifest_version");
    }
    let expanded = !manifest.textures.is_empty()
        || !manifest.audio.is_empty()
        || !manifest.rules.is_empty()
        || !manifest.scenarios.is_empty();
    let model_targets = if manifest.format_version == 1 {
        &MODEL_TARGETS[..6]
    } else {
        &MODEL_TARGETS[..]
    };
    if (manifest.format_version == 1 && expanded)
        || (manifest.models.is_empty() && !expanded)
        || !valid_asset_map(&manifest.textures, TEXTURE_TARGETS, ".png")
        || !valid_asset_map(&manifest.audio, AUDIO_TARGETS, ".wav")
        || manifest.rules.len() > 128
        || manifest.scenarios.len() > 8
        || manifest.id.is_empty()
        || manifest.id.len() > 80
        || !manifest
            .id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"-_".contains(&c))
        || manifest.name.trim().is_empty()
        || manifest.name.chars().count() > 100
        || manifest.models.len() > model_targets.len()
        || manifest.models.iter().any(|(target, model)| {
            !model_targets.contains(&target.as_str())
                || !is_asset_path(&model.model, ".glb")
                || !(0.1..=5.0).contains(&model.scale)
        })
    {
        return Err("manifest_invalid");
    }
    Ok(manifest)
}

#[cfg(windows)]
pub(crate) fn local_project(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let name = key.strip_prefix("local:").ok_or("mod_unavailable")?;
    local_item(&local_root(app)?, name).ok_or_else(|| "mod_unavailable".into())
}

#[cfg(windows)]
pub(crate) fn project_identity(root: &Path) -> Result<(String, String), String> {
    let manifest = read_manifest(root)?;
    Ok((manifest.id, manifest.name))
}

#[cfg(windows)]
pub(crate) fn stage_mod(root: &Path, destination: &Path) -> Result<(), String> {
    let manifest = read_manifest(root)?;
    fs::create_dir(destination).map_err(|error| error.to_string())?;
    for model in manifest.models.values() {
        let bytes = read_file(root, &model.model, MODEL_LIMIT).ok_or("model_unavailable")?;
        if bytes.len() < 12
            || !bytes.starts_with(b"glTF\x02\0\0\0")
            || u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize != bytes.len()
        {
            return Err("model_invalid".into());
        }
        let target = destination.join(&model.model);
        fs::create_dir_all(target.parent().unwrap())
            .and_then(|_| fs::write(target, bytes))
            .map_err(|error| error.to_string())?;
    }
    for (kind, assets) in [("textures", &manifest.textures), ("audio", &manifest.audio)] {
        for path in assets.values() {
            let target = destination.join(path);
            let bytes = read_asset(root, path, kind)?;
            fs::create_dir_all(target.parent().unwrap())
                .and_then(|_| fs::write(target, bytes))
                .map_err(|error| error.to_string())?;
        }
    }
    let bytes = serde_json::to_vec_pretty(&manifest).map_err(|error| error.to_string())?;
    fs::write(destination.join("mod.json"), bytes).map_err(|error| error.to_string())
}

fn entry(key: String, source: &'static str, root: Option<PathBuf>) -> ModEntry {
    let parsed = root
        .and_then(|root| root.canonicalize().ok())
        .ok_or("waiting_for_steam")
        .and_then(|root| read_manifest(&root));
    let (manifest, problem) = match parsed {
        Ok(manifest) => (Some(manifest), None),
        Err(problem) => (None, Some(problem)),
    };
    ModEntry {
        key,
        source,
        manifest,
        problem,
        workshop_id: None,
    }
}

#[tauri::command]
pub async fn list_mods(app: AppHandle) -> Result<ModCatalog, String> {
    let root = local_root(&app)?;
    #[cfg(windows)]
    let client = crate::steam::workshop_client(&app);
    let mut entries: Vec<_> = fs::read_dir(&root)
        .map_err(|error| error.to_string())?
        .flatten()
        .filter_map(|item| {
            let name = item.file_name().into_string().ok()?;
            let path = local_item(&root, &name)?;
            let mut item = entry(format!("local:{name}"), "local", Some(path.clone()));
            #[cfg(windows)]
            if let Some(client) = &client {
                item.workshop_id = crate::workshop_publish::cached_workshop_id(client, &path);
            }
            Some(item)
        })
        .take(128)
        .collect();
    entries.sort_by(|a, b| a.key.cmp(&b.key));
    let workshop = crate::steam::workshop_items(&app);
    let workshop_available = workshop.is_some();
    entries.extend(
        workshop
            .into_iter()
            .flatten()
            .map(|(id, root)| entry(format!("workshop:{id}"), "workshop", root)),
    );
    Ok(ModCatalog {
        workshop_available,
        entries,
    })
}

#[tauri::command]
pub async fn restore_workshop_mods(app: AppHandle, keys: Vec<String>) -> Result<(), String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        use steamworks::{FileType, PublishedFileId};
        let client = crate::steam::workshop_client(&app).ok_or("workshop_unavailable")?;
        let ugc = client.ugc();
        let mut known = ugc
            .subscribed_items(true)
            .into_iter()
            .map(|id| id.0)
            .collect::<std::collections::BTreeSet<_>>();
        let missing: Vec<_> = keys
            .iter()
            .take(64)
            .filter_map(|key| key.strip_prefix("workshop:")?.parse::<u64>().ok())
            .filter(|id| *id != 0 && known.insert(*id))
            .map(PublishedFileId)
            .collect();
        if missing.is_empty() {
            return Ok(());
        }
        let app_id = client.utils().app_id();
        let (send, receive) = std::sync::mpsc::channel();
        ugc.query_items(missing.clone())
            .map_err(|_| "workshop_restore_failed")?
            .fetch(move |result| {
                let _ = send.send(result.map(|results| {
                    (0..results.returned_results())
                        .filter_map(|index| results.get(index))
                        .filter(|item| {
                            item.consumer_app_id == Some(app_id)
                                && !item.banned
                                && item.file_type == FileType::Community
                        })
                        .map(|item| item.published_file_id)
                        .collect::<Vec<_>>()
                }));
            });
        let items = receive
            .recv_timeout(std::time::Duration::from_secs(8))
            .map_err(|_| "workshop_restore_failed")?
            .map_err(|_| "workshop_restore_failed")?;
        let subscribed = ugc.subscribed_items(true);
        for id in &items {
            if missing.contains(id) && !subscribed.contains(id) {
                ugc.subscribe_item(*id, |result| {
                    if let Err(error) = result {
                        eprintln!("Workshop subscription restore: {error}");
                    }
                });
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (app, keys);
        Err("workshop_unavailable".into())
    }
}

fn mod_root(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let root = if let Some(name) = key.strip_prefix("local:") {
        local_item(&local_root(app)?, name)
    } else if let Some(id) = key
        .strip_prefix("workshop:")
        .and_then(|id| id.parse::<u64>().ok())
    {
        crate::steam::workshop_items(app)
            .into_iter()
            .flatten()
            .find(|(candidate, _)| *candidate == id)
            .and_then(|(_, root)| root)
    } else {
        None
    }
    .ok_or("mod_unavailable")?;
    root.canonicalize().map_err(|_| "mod_unavailable".into())
}

#[tauri::command]
pub async fn read_mod_asset(
    app: AppHandle,
    key: String,
    kind: String,
    target: String,
) -> Result<tauri::ipc::Response, String> {
    let root = mod_root(&app, &key)?;
    let manifest = read_manifest(&root)?;
    let assets = match kind.as_str() {
        "textures" => &manifest.textures,
        "audio" => &manifest.audio,
        _ => return Err("asset_unknown".into()),
    };
    let path = assets.get(&target).ok_or("asset_unknown")?;
    Ok(tauri::ipc::Response::new(read_asset(&root, path, &kind)?))
}

#[tauri::command]
pub async fn read_mod_model(
    app: AppHandle,
    key: String,
    target: String,
) -> Result<tauri::ipc::Response, String> {
    let root = mod_root(&app, &key)?;
    let manifest = read_manifest(&root)?;
    let model = manifest.models.get(&target).ok_or("model_unknown")?;
    let bytes = read_file(&root, &model.model, MODEL_LIMIT).ok_or("model_unavailable")?;
    if !bytes.starts_with(b"glTF") {
        return Err("model_invalid".into());
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn open_mods_folder(app: AppHandle) -> Result<(), String> {
    let root = app.state::<crate::storage::GameStorage>().mods();
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(root)
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = root;
        Err("Opening the mods folder is unavailable".into())
    }
}
