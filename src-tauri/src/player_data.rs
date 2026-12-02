use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;

const MAX_DATA: usize = 32 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DataFile {
    Window,
    Preferences,
    Language,
    Mods,
    Campaign,
}

impl DataFile {
    fn name(self) -> &'static str {
        match self {
            Self::Window => "window.json",
            Self::Preferences => "preferences.json",
            Self::Language => "language.json",
            Self::Mods => "mods.json",
            Self::Campaign => "campaign.json",
        }
    }

    fn max_bytes(self) -> usize {
        match self {
            Self::Campaign => MAX_DATA,
            _ => 64 * 1024,
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Record {
    updated_at: u64,
    data: String,
}

pub struct PlayerData {
    directory: PathBuf,
    lock: Mutex<()>,
    #[cfg(windows)]
    client: steamworks::Client,
}

impl PlayerData {
    pub fn new(game: &Path, #[cfg(windows)] client: steamworks::Client) -> Self {
        let directory = game.join("saves");
        #[cfg(windows)]
        let directory = directory.join(client.user().steam_id().raw().to_string());
        Self {
            directory,
            lock: Mutex::new(()),
            #[cfg(windows)]
            client,
        }
    }

    pub fn load(&self, file: DataFile) -> io::Result<Option<String>> {
        let _lock = self.lock.lock().expect("player data lock poisoned");
        let path = self.directory.join(file.name());
        let local = read_local(&path, file)?;
        let cloud = self.read_cloud(file);
        // Prefer the most recent copy, including changes made while Cloud was disabled.
        if let Some((bytes, remote)) = cloud {
            if local
                .as_ref()
                .is_none_or(|record| remote.updated_at > record.updated_at)
            {
                atomic_write(&path, &bytes)?;
                return Ok(Some(remote.data));
            }
            if local
                .as_ref()
                .is_some_and(|record| record.updated_at == remote.updated_at)
            {
                return Ok(local.map(|record| record.data));
            }
        }
        if let Some(record) = &local {
            self.send_cloud(file, &serde_json::to_vec(record)?);
        }
        Ok(local.map(|record| record.data))
    }

    pub fn save(&self, file: DataFile, data: String) -> io::Result<bool> {
        if data.len() > file.max_bytes() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Save is too large",
            ));
        }
        let _lock = self.lock.lock().expect("player data lock poisoned");
        let path = self.directory.join(file.name());
        let previous = read_local(&path, file)?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let updated_at = previous
            .as_ref()
            .map_or(now, |record| now.max(record.updated_at.saturating_add(1)));
        let record = previous
            .filter(|record| record.data == data)
            .unwrap_or(Record { updated_at, data });
        let bytes = serde_json::to_vec(&record)?;
        atomic_write(&path, &bytes)?;
        Ok(self.send_cloud(file, &bytes))
    }

    #[cfg(windows)]
    fn cloud_enabled(&self) -> bool {
        let remote = self.client.remote_storage();
        self.client.utils().app_id() != steamworks::AppId(480)
            && remote.is_cloud_enabled_for_app()
            && remote.is_cloud_enabled_for_account()
    }

    fn read_cloud(&self, file: DataFile) -> Option<(Vec<u8>, Record)> {
        #[cfg(windows)]
        if self.cloud_enabled() {
            use steamworks::sys::*;
            let name = std::ffi::CString::new(file.name()).unwrap();
            // The owned Steam client keeps the flat SDK interface alive.
            unsafe {
                let storage = SteamAPI_SteamRemoteStorage_v016();
                if !storage.is_null()
                    && SteamAPI_ISteamRemoteStorage_FileExists(storage, name.as_ptr())
                {
                    let size = SteamAPI_ISteamRemoteStorage_GetFileSize(storage, name.as_ptr());
                    if size > 0 && size as usize <= file.max_bytes() * 2 + 1024 {
                        let mut bytes = vec![0; size as usize];
                        if SteamAPI_ISteamRemoteStorage_FileRead(
                            storage,
                            name.as_ptr(),
                            bytes.as_mut_ptr().cast(),
                            size,
                        ) == size
                        {
                            let record = decode_record(&bytes, file)?;
                            return Some((bytes, record));
                        }
                    }
                }
            }
        }
        let _ = file;
        None
    }

    fn send_cloud(&self, file: DataFile, bytes: &[u8]) -> bool {
        #[cfg(windows)]
        if self.cloud_enabled() {
            use steamworks::sys::*;
            let name = std::ffi::CString::new(file.name()).unwrap();
            unsafe {
                let storage = SteamAPI_SteamRemoteStorage_v016();
                if !storage.is_null() {
                    return SteamAPI_ISteamRemoteStorage_FileWrite(
                        storage,
                        name.as_ptr(),
                        bytes.as_ptr().cast(),
                        bytes.len() as i32,
                    );
                }
            }
        }
        let _ = (file, bytes);
        false
    }
}

fn decode_record(bytes: &[u8], file: DataFile) -> Option<Record> {
    let record: Record = serde_json::from_slice(bytes).ok()?;
    (record.data.len() <= file.max_bytes()).then_some(record)
}

fn read_local(path: &Path, file: DataFile) -> io::Result<Option<Record>> {
    match fs::read(path) {
        Ok(bytes) => Ok(decode_record(&bytes, file)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static NEXT_TEMPORARY: AtomicU64 = AtomicU64::new(0);
    let parent = path.parent().expect("save path has a parent");
    fs::create_dir_all(parent)?;
    let (temporary, mut file) = loop {
        let sequence = NEXT_TEMPORARY.fetch_add(1, Ordering::Relaxed);
        let temporary = parent.join(format!(".duchies-{}-{sequence}.tmp", std::process::id()));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
        {
            Ok(file) => break (temporary, file),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    };
    let written = file.write_all(bytes);
    drop(file);
    let result = written.and_then(|_| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

#[tauri::command]
pub async fn load_player_data(
    file: DataFile,
    data: State<'_, std::sync::Arc<PlayerData>>,
) -> Result<Option<String>, String> {
    let data = data.inner().clone();
    tauri::async_runtime::spawn_blocking(move || data.load(file))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn save_player_data(
    file: DataFile,
    value: String,
    data: State<'_, std::sync::Arc<PlayerData>>,
) -> Result<bool, String> {
    if matches!(file, DataFile::Window) {
        return Err("Window settings are maintained by the game".into());
    }
    let data = data.inner().clone();
    tauri::async_runtime::spawn_blocking(move || data.save(file, value))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}
