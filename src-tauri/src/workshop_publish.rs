use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::{ipc::Channel, AppHandle};

#[cfg(windows)]
pub(crate) use windows::cached_workshop_id;

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Visibility {
    #[default]
    Private,
    FriendsOnly,
    Public,
    Unlisted,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkshopDraft {
    title: String,
    description: String,
    tags: Vec<String>,
    visibility: Visibility,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkshopProject {
    item_id: String,
    draft: WorkshopDraft,
    #[serde(default)]
    published: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UploadProgress {
    stage: &'static str,
    processed: u64,
    total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishResult {
    item_id: String,
    agreement_required: bool,
}

#[tauri::command]
pub async fn workshop_project(
    app: AppHandle,
    key: String,
) -> Result<Option<WorkshopProject>, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || windows::project(&app, &key))
        .await
        .map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (app, key);
        Err("workshop_unavailable".into())
    }
}

#[tauri::command]
pub async fn workshop_projects(
    app: AppHandle,
    keys: Vec<String>,
) -> Result<BTreeMap<String, Result<Option<WorkshopProject>, String>>, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        let client = crate::steam::workshop_client(&app).ok_or("workshop_unavailable")?;
        let mut owned = None;
        Ok(keys
            .into_iter()
            .take(128)
            .map(|key| {
                let result = crate::mods::local_project(&app, &key)
                    .and_then(|root| windows::find_project(&client, &root, &mut owned));
                (key, result)
            })
            .collect())
    })
    .await
    .map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (app, keys);
        Err("workshop_unavailable".into())
    }
}

#[tauri::command]
pub async fn publish_workshop_mod(
    app: AppHandle,
    key: String,
    draft: WorkshopDraft,
    preview: Option<Vec<u8>>,
    change_note: String,
    progress: Channel<UploadProgress>,
) -> Result<PublishResult, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        windows::publish(&app, &key, draft, preview, change_note, progress)
    })
    .await
    .map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (app, key, draft, preview, change_note, progress);
        Err("workshop_unavailable".into())
    }
}

#[tauri::command]
pub fn open_workshop_item(app: AppHandle, item_id: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        crate::steam::workshop_client(&app).ok_or("workshop_unavailable")?;
        let id = item_id
            .parse::<u64>()
            .map_err(|_| "workshop_item_invalid")?;
        std::process::Command::new("explorer.exe")
            .arg(format!("steam://url/CommunityFilePage/{id}"))
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, item_id);
        Err("workshop_unavailable".into())
    }
}

#[tauri::command]
pub fn open_workshop_agreement(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        let client = crate::steam::workshop_client(&app).ok_or("workshop_unavailable")?;
        unsafe {
            use steamworks::sys::*;
            let ugc = SteamAPI_SteamUGC_v021();
            if !ugc.is_null() && SteamAPI_ISteamUGC_ShowWorkshopEULA(ugc) {
                return Ok(());
            }
        }
        drop(client);
        std::process::Command::new("explorer.exe")
            .arg("https://steamcommunity.com/workshop/workshoplegalagreement/")
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("workshop_unavailable".into())
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        fs, io,
        panic::{catch_unwind, AssertUnwindSafe},
        path::{Path, PathBuf},
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Mutex,
        },
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };
    use steamworks::{
        AppIDs, Client, FileType, PublishedFileId, PublishedFileVisibility, QueryResult, UGCType,
        UpdateStatus, UserList, UserListOrder,
    };
    use tauri::Manager;

    const PREVIEW_MAX: usize = 1024 * 1024;
    const MOD_METADATA: &str = "duchies-mod:";
    static UPLOAD: Mutex<()> = Mutex::new(());
    static CREATE_PENDING: AtomicBool = AtomicBool::new(false);

    fn project_filename(client: &steamworks::Client) -> String {
        format!(
            ".workshop-{}-{}.json",
            client.utils().app_id().0,
            client.user().steam_id().raw()
        )
    }

    fn read_project(root: &Path, filename: &str) -> Result<Option<WorkshopProject>, String> {
        if !root.join(filename).exists() {
            return Ok(None);
        }
        let bytes =
            crate::mods::read_file(root, filename, 16 * 1024).ok_or("workshop_project_invalid")?;
        let project: WorkshopProject =
            serde_json::from_slice(&bytes).map_err(|_| "workshop_project_invalid")?;
        project
            .item_id
            .parse::<u64>()
            .ok()
            .filter(|id| *id != 0)
            .ok_or("workshop_project_invalid")?;
        Ok(Some(project))
    }

    fn write_project(root: &Path, filename: &str, project: &WorkshopProject) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(project).map_err(|error| error.to_string())?;
        crate::player_data::atomic_write(&root.join(filename), &bytes)
            .map_err(|error| format!("Workshop ID {}: {error}", project.item_id))
    }

    pub(crate) fn cached_workshop_id(client: &Client, root: &Path) -> Option<String> {
        read_project(root, &project_filename(client))
            .ok()
            .flatten()
            .filter(|project| project.published)
            .map(|project| project.item_id)
    }

    pub fn project(app: &AppHandle, key: &str) -> Result<Option<WorkshopProject>, String> {
        let client = crate::steam::workshop_client(app).ok_or("workshop_unavailable")?;
        find_project(&client, &crate::mods::local_project(app, key)?, &mut None)
    }

    pub(super) struct OwnedItem {
        item: QueryResult,
        mod_id: Option<String>,
    }

    fn owned_items(client: &Client) -> Result<Vec<OwnedItem>, String> {
        let app_id = client.utils().app_id();
        let owner = client.user().steam_id();
        let ugc = client.ugc();
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut items = Vec::new();
        let mut scanned = 0;
        for page in 1..=20 {
            let query = ugc
                .query_user(
                    owner.account_id(),
                    UserList::Published,
                    UGCType::Items,
                    UserListOrder::LastUpdatedDesc,
                    AppIDs::ConsumerAppId(app_id),
                    page,
                )
                .map_err(|_| "workshop_lookup_failed")?;
            let (send, receive) = mpsc::channel();
            query
                .include_metadata(true)
                .set_return_long_description(true)
                .fetch(move |result| {
                    let _ = send.send(result.map(|results| {
                        let matches = (0..results.returned_results())
                            .filter_map(|index| {
                                let item = results.get(index)?;
                                if item.owner != owner || item.consumer_app_id != Some(app_id) {
                                    return None;
                                }
                                let mod_id = results
                                    .get_metadata(index)
                                    .and_then(|bytes| String::from_utf8(bytes).ok())
                                    .and_then(|metadata| {
                                        metadata
                                            .trim_end_matches('\0')
                                            .strip_prefix(MOD_METADATA)
                                            .map(str::to_owned)
                                    });
                                Some(OwnedItem { item, mod_id })
                            })
                            .collect::<Vec<_>>();
                        (matches, results.returned_results(), results.total_results())
                    }));
                });
            let (matches, returned, total) = receive
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| "workshop_lookup_failed")?
                .map_err(|_| "workshop_lookup_failed")?;
            scanned += returned;
            items.extend(matches);
            if scanned >= total {
                return Ok(items);
            }
            if returned == 0 {
                break;
            }
        }
        Err("workshop_lookup_failed".into())
    }

    pub(super) fn find_project(
        client: &Client,
        root: &Path,
        owned: &mut Option<Result<Vec<OwnedItem>, String>>,
    ) -> Result<Option<WorkshopProject>, String> {
        let filename = project_filename(client);
        if let Some(project) = read_project(root, &filename)? {
            return Ok(Some(project));
        }
        let (id, name) = crate::mods::project_identity(root)?;
        let items = owned
            .get_or_insert_with(|| owned_items(client))
            .as_ref()
            .map_err(Clone::clone)?;
        let mut matches: Vec<_> = items
            .iter()
            .filter(|entry| entry.mod_id.as_deref() == Some(id.as_str()))
            .collect();
        if matches.is_empty() {
            let name = name.trim().to_lowercase();
            matches.extend(items.iter().filter(|entry| {
                entry.mod_id.is_none() && entry.item.title.trim().to_lowercase() == name
            }));
        }
        let item = match matches.as_slice() {
            [] => return Ok(None),
            [entry] => &entry.item,
            _ => return Err("workshop_lookup_ambiguous".into()),
        };
        let visibility = match item.visibility {
            PublishedFileVisibility::Private => Visibility::Private,
            PublishedFileVisibility::FriendsOnly => Visibility::FriendsOnly,
            PublishedFileVisibility::Public => Visibility::Public,
            PublishedFileVisibility::Unlisted => Visibility::Unlisted,
        };
        let project = WorkshopProject {
            item_id: item.published_file_id.0.to_string(),
            draft: WorkshopDraft {
                title: item.title.clone(),
                description: item.description.clone(),
                tags: item.tags.clone(),
                visibility,
            },
            published: item.file_size > 0
                || item.time_updated > item.time_created
                || matches[0].mod_id.is_some(),
        };
        // Keep the link available offline and let the author work from a read-only folder.
        let _ = write_project(root, &filename, &project);
        Ok(Some(project))
    }

    struct Staging {
        path: PathBuf,
        keep: bool,
    }

    impl Staging {
        fn create(game: &Path) -> io::Result<Self> {
            let time = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let root = game.canonicalize()?.join(".workshop-staging");
            fs::create_dir_all(&root)?;
            if root.canonicalize()? != root {
                return Err(io::Error::other("Workshop staging directory is redirected"));
            }
            let path = root.join(format!("{}-{time}", std::process::id()));
            fs::create_dir(&path)?;
            Ok(Self { path, keep: false })
        }
    }

    impl Drop for Staging {
        fn drop(&mut self) {
            if !self.keep {
                let _ = fs::remove_dir_all(&self.path);
            }
        }
    }

    fn preview_extension(bytes: &[u8]) -> Result<&'static str, String> {
        if bytes.len() >= PREVIEW_MAX {
            return Err("workshop_preview_too_large".into());
        }
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() > 32 {
            return Ok("png");
        }
        if bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9]) {
            return Ok("jpg");
        }
        Err("workshop_preview_invalid".into())
    }

    fn validate(draft: &mut WorkshopDraft, change_note: &str) -> Result<(), String> {
        draft.title = draft.title.trim().into();
        draft.description = draft.description.trim().into();
        if draft.title.is_empty()
            || draft.title.len() > 128
            || draft.title.contains('\0')
            || draft.description.len() > 4096
            || draft.description.contains('\0')
            || change_note.len() > 1024
            || change_note.contains('\0')
        {
            return Err("workshop_text_invalid".into());
        }
        draft.tags = draft
            .tags
            .iter()
            .map(|tag| tag.trim().to_owned())
            .filter(|tag| !tag.is_empty())
            .collect();
        if draft.tags.len() > 10
            || draft.tags.iter().any(|tag| {
                tag.len() > 40 || !tag.bytes().all(|c| (32..=126).contains(&c) && c != b',')
            })
        {
            return Err("workshop_tags_invalid".into());
        }
        Ok(())
    }

    pub fn publish(
        app: &AppHandle,
        key: &str,
        mut draft: WorkshopDraft,
        preview: Option<Vec<u8>>,
        change_note: String,
        progress: Channel<UploadProgress>,
    ) -> Result<PublishResult, String> {
        let _in_flight = UPLOAD.try_lock().map_err(|_| "workshop_busy")?;
        let client = crate::steam::workshop_client(app).ok_or("workshop_unavailable")?;
        validate(&mut draft, &change_note)?;
        let root = crate::mods::local_project(app, key)?;
        let filename = project_filename(&client);
        let (mod_id, _) = crate::mods::project_identity(&root)?;
        let report = |stage, processed, total| {
            let _ = progress.send(UploadProgress {
                stage,
                processed,
                total,
            });
        };

        report("checking", 0, 0);
        let saved = find_project(&client, &root, &mut None)?;
        let mut staging = Staging::create(&app.state::<crate::storage::GameStorage>().root)
            .map_err(|error| error.to_string())?;
        let content = staging.path.join("content");
        crate::mods::stage_mod(&root, &content)?;
        let preview_path = if let Some(bytes) = preview {
            let path = staging
                .path
                .join(format!("preview.{}", preview_extension(&bytes)?));
            fs::write(&path, bytes).map_err(|error| error.to_string())?;
            Some(path)
        } else {
            None
        };
        if saved.as_ref().is_none_or(|record| !record.published) && preview_path.is_none() {
            return Err("workshop_preview_required".into());
        }
        let ugc = client.ugc();
        let app_id = client.utils().app_id();
        let mut project = WorkshopProject {
            item_id: String::new(),
            draft,
            published: false,
        };
        if let Some(saved) = saved {
            project.item_id = saved.item_id;
            project.published = saved.published;
        } else {
            report("creating", 0, 0);
            let (send, receive) = mpsc::channel();
            let callback_root = root.clone();
            let callback_filename = filename.clone();
            // Store the ID in the callback even if the UI has stopped waiting for Steam.
            let initial_draft = project.draft.clone();
            if CREATE_PENDING.swap(true, Ordering::AcqRel) {
                return Err("workshop_busy".into());
            }
            ugc.create_item(app_id, FileType::Community, move |result| {
                let outcome =
                    result
                        .map_err(|error| error.to_string())
                        .and_then(|(id, agreement)| {
                            let record = WorkshopProject {
                                item_id: id.0.to_string(),
                                draft: initial_draft,
                                published: false,
                            };
                            write_project(&callback_root, &callback_filename, &record)?;
                            Ok((record.item_id, agreement))
                        });
                CREATE_PENDING.store(false, Ordering::Release);
                let _ = send.send(outcome);
            });
            let (id, agreement_required) = receive
                .recv_timeout(Duration::from_secs(90))
                .map_err(|_| "workshop_create_timeout")??;
            if agreement_required {
                return Ok(PublishResult {
                    item_id: id,
                    agreement_required,
                });
            }
            project.item_id = id;
        }
        let id = PublishedFileId(
            project
                .item_id
                .parse()
                .map_err(|_| "workshop_project_invalid")?,
        );
        let (send, receive) = mpsc::channel();
        let draft = &project.draft;
        // The Steamworks wrapper asserts when a setter is rejected. Convert those
        // rejections into a form error while retaining the existing Workshop ID.
        let upload = catch_unwind(AssertUnwindSafe(|| {
            let visibility = match draft.visibility {
                Visibility::Private => PublishedFileVisibility::Private,
                Visibility::FriendsOnly => PublishedFileVisibility::FriendsOnly,
                Visibility::Public => PublishedFileVisibility::Public,
                Visibility::Unlisted => PublishedFileVisibility::Unlisted,
            };
            let mut request = ugc
                .start_item_update(app_id, id)
                .title(&draft.title)
                .description(&draft.description)
                .visibility(visibility)
                .tags(draft.tags.clone(), false)
                .metadata(&format!("{MOD_METADATA}{mod_id}"))
                .content_path(&content);
            if let Some(path) = preview_path.as_ref() {
                request = request.preview_path(path);
            }
            request.submit(Some(&change_note), move |result| {
                let _ = send.send(result);
            })
        }))
        .map_err(|_| "workshop_sdk_rejected")?;

        report("preparing", 0, 0);
        let deadline = Instant::now() + Duration::from_secs(600);
        let agreement_required = loop {
            match receive.recv_timeout(Duration::from_millis(350)) {
                Ok(result) => break result.map_err(|error| error.to_string())?.1,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("workshop_upload_interrupted".into())
                }
                Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() >= deadline => {
                    staging.keep = true;
                    return Err("workshop_upload_timeout".into());
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let (status, processed, total) = upload.progress();
                    let stage = match status {
                        UpdateStatus::UploadingContent => "uploading",
                        UpdateStatus::UploadingPreviewFile => "uploading_preview",
                        UpdateStatus::CommittingChanges => "finishing",
                        _ => "preparing",
                    };
                    report(stage, processed, total);
                }
            }
        };
        project.published |= !agreement_required;
        write_project(&root, &filename, &project)?;
        Ok(PublishResult {
            item_id: project.item_id,
            agreement_required,
        })
    }
}
