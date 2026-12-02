use std::{
    fs::{self, OpenOptions},
    io,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

pub struct GameStorage {
    pub root: PathBuf,
}

impl GameStorage {
    pub fn open(app: &AppHandle) -> io::Result<Self> {
        let executable = std::env::current_exe()?;
        let root = executable
            .parent()
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, "Game directory is unavailable")
            })?
            .to_path_buf();
        let storage = Self { root };
        fs::create_dir_all(storage.mods())?;
        fs::create_dir_all(storage.webview())?;
        storage.import_previous_installation(app)?;
        Ok(storage)
    }

    pub fn mods(&self) -> PathBuf {
        self.root.join("mods")
    }

    pub fn webview(&self) -> PathBuf {
        self.root.join("WebView2")
    }

    pub fn settings(&self) -> PathBuf {
        self.root.join("settings.json")
    }

    fn import_previous_installation(&self, app: &AppHandle) -> io::Result<()> {
        let marker = self.root.join(".storage-v1");
        if marker.is_file() {
            return Ok(());
        }

        let settings = self.settings();
        let legacy_electron = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .map(|path| path.join("Балтийские пути").join("settings.json"));
        for previous in [
            app.path()
                .app_config_dir()
                .ok()
                .map(|root| root.join("settings.json")),
            legacy_electron,
        ]
        .into_iter()
        .flatten()
        {
            if !settings.exists() && previous.is_file() {
                copy_if_missing(&previous, &settings)?;
            }
        }

        if let Ok(previous) = app.path().app_data_dir() {
            let previous = previous.join("mods");
            if previous.is_dir() && previous.canonicalize()? != self.mods().canonicalize()? {
                for item in fs::read_dir(&previous)? {
                    let item = item?;
                    let destination = self.mods().join(item.file_name());
                    if item.file_type()?.is_dir() && !destination.exists() {
                        copy_tree(&item.path(), &destination)?;
                    }
                }
            }
        }

        if let Ok(previous) = app.path().app_local_data_dir() {
            let relative = Path::new("EBWebView").join("Default").join("Local Storage");
            let previous = previous.join(&relative);
            let destination = self.webview().join(&relative);
            if previous.is_dir() && !destination.exists() {
                copy_tree(&previous, &destination)?;
            }
        }

        fs::write(marker, b"1\n")
    }
}

fn copy_if_missing(source: &Path, destination: &Path) -> io::Result<()> {
    let mut source = fs::File::open(source)?;
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
    {
        Ok(mut file) => {
            io::copy(&mut source, &mut file)?;
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error),
    }
}

fn copy_tree(source: &Path, destination: &Path) -> io::Result<()> {
    fs::create_dir_all(destination)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        if entry.file_name() == "LOCK" {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const REPARSE_POINT: u32 = 0x400;
            if fs::symlink_metadata(entry.path())?.file_attributes() & REPARSE_POINT != 0 {
                continue;
            }
        }
        let kind = entry.file_type()?;
        let target = destination.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            copy_if_missing(&entry.path(), &target)?;
        }
    }
    Ok(())
}
