use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignWin {
    pub campaign_id: Option<String>,
    pub map: String,
    pub path: String,
    pub starting_rivals: usize,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Profile {
    earned: BTreeSet<String>,
    maps_won: BTreeSet<String>,
    campaign_wins: BTreeMap<String, String>,
}

impl Profile {
    fn record_win(&mut self, win: CampaignWin) {
        self.earned.insert("ACH_CROWN_FIRST_VICTORY".into());
        if matches!(win.map.as_str(), "baltic" | "mediterranean") {
            self.maps_won.insert(win.map);
        }
        if self.maps_won.contains("baltic") && self.maps_won.contains("mediterranean") {
            self.earned.insert("ACH_CROWN_TWO_MAPS".into());
        }
        if let Some(id) = win.campaign_id {
            let path = if win.starting_rivals >= 3 {
                win.path
            } else {
                String::new()
            };
            self.campaign_wins.entry(id).or_insert(path);
        }
        if ["military", "trade", "diplomacy"]
            .iter()
            .all(|path| self.campaign_wins.values().any(|won| won == path))
        {
            self.earned.insert("ACH_CROWN_THREE_PATHS".into());
        }
    }
}

#[derive(Default, Serialize)]
pub struct AchievementSync {
    unlocked: Vec<String>,
    available: Option<usize>,
}

#[tauri::command]
pub fn sync_achievements(
    earned: Vec<String>,
    win: Option<CampaignWin>,
    inspect: Option<bool>,
    app: tauri::AppHandle,
) -> Result<AchievementSync, String> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        let progress = app.state::<windows::Achievements>();
        let unlocked = progress.record(earned, win)?;
        let available = inspect.unwrap_or(false).then(|| progress.available_count());
        Ok(AchievementSync {
            unlocked,
            available,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (earned, win, inspect, app);
        Ok(AchievementSync::default())
    }
}

#[cfg(windows)]
pub use windows::Achievements;

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        fs, io,
        path::{Path, PathBuf},
        sync::{
            atomic::{AtomicU8, Ordering},
            Arc, Mutex,
        },
        time::{Duration, Instant},
    };

    const DEFINITIONS: &str =
        include_str!("../../steam-store/achievements/5780120-achievements-definitions.csv");

    pub struct Achievements {
        client: steamworks::Client,
        path: PathBuf,
        state: Mutex<Pending>,
        store_result: Arc<AtomicU8>,
        _callback: steamworks::CallbackHandle,
    }

    #[derive(Default)]
    struct Pending {
        profile: Profile,
        submitted: BTreeSet<String>,
        awaiting: Option<(Instant, BTreeSet<String>)>,
        retry_store: bool,
    }

    impl Achievements {
        pub fn load(client: steamworks::Client, game: &Path) -> Self {
            let directory = game
                .join("saves")
                .join(client.user().steam_id().raw().to_string());
            let path = directory.join("achievements.json");
            let profile = fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default();
            let store_result = Arc::new(AtomicU8::new(0));
            let result = store_result.clone();
            let callback = client.register_callback(move |event: steamworks::UserStatsStored| {
                if event.game_id.app_id() == steamworks::AppId(5780120) {
                    result.store(if event.result.is_ok() { 1 } else { 2 }, Ordering::Relaxed);
                }
            });
            Self {
                client,
                store_result,
                _callback: callback,
                path,
                state: Mutex::new(Pending {
                    profile,
                    ..Pending::default()
                }),
            }
        }

        pub fn record(
            &self,
            earned: Vec<String>,
            win: Option<CampaignWin>,
        ) -> Result<Vec<String>, String> {
            if self.client.utils().app_id() != steamworks::AppId(5780120) {
                return Ok(Vec::new());
            }
            if earned.len() > 21
                || earned.iter().any(|id| {
                    id.starts_with("ACH_CROWN_")
                        || !DEFINITIONS
                            .lines()
                            .any(|line| line.split(',').next() == Some(id))
                })
                || win.as_ref().is_some_and(|win| {
                    !matches!(win.path.as_str(), "military" | "trade" | "diplomacy")
                        || win.map.len() > 64
                        || win.campaign_id.as_ref().is_some_and(|id| id.len() > 64)
                })
            {
                return Err("Invalid achievement record".into());
            }
            let mut state = self.state.lock().map_err(|error| error.to_string())?;
            let mut unlocked = Vec::new();
            if !earned.is_empty() || win.is_some() {
                let mut profile = state.profile.clone();
                profile.earned.extend(earned);
                if let Some(win) = win {
                    profile.record_win(win);
                }
                let stats = self.client.user_stats();
                unlocked.extend(
                    profile
                        .earned
                        .difference(&state.profile.earned)
                        .filter(|id| stats.achievement(id).get() != Ok(true))
                        .cloned(),
                );
                let bytes = serde_json::to_vec(&profile).map_err(|error| error.to_string())?;
                write_if_changed(&self.path, &bytes).map_err(|error| error.to_string())?;
                state.profile = profile;
            }
            self.submit(&mut state);
            Ok(unlocked)
        }

        pub fn available_count(&self) -> usize {
            if self.client.utils().app_id() != steamworks::AppId(5780120) {
                return 0;
            }
            let stats = self.client.user_stats();
            DEFINITIONS
                .lines()
                .skip(1)
                .filter_map(|line| line.split(',').next())
                .filter(|id| stats.achievement(id).get().is_ok())
                .count()
        }

        fn submit(&self, state: &mut Pending) {
            if let Some((started, ids)) = &state.awaiting {
                match self.store_result.swap(0, Ordering::Relaxed) {
                    1 => {
                        state.submitted.extend(ids.iter().cloned());
                        state.retry_store = false;
                    }
                    0 if started.elapsed() < Duration::from_secs(60) => return,
                    _ => state.retry_store = true,
                }
                state.awaiting = None;
            }

            let stats = self.client.user_stats();
            let mut changed = BTreeSet::new();
            for id in state.profile.earned.difference(&state.submitted) {
                let achievement = stats.achievement(id);
                match achievement.get() {
                    Ok(true) if !state.retry_store => {
                        changed.insert(id.clone());
                    }
                    Ok(_) if achievement.set().is_ok() => {
                        state.retry_store = true;
                        changed.insert(id.clone());
                    }
                    _ => {}
                }
            }
            if !state.retry_store {
                state.submitted.extend(changed);
            } else if !changed.is_empty() {
                self.store_result.store(0, Ordering::Relaxed);
                if stats.store_stats().is_ok() {
                    state.awaiting = Some((Instant::now(), changed));
                }
            }
        }
    }

    fn write_if_changed(path: &Path, bytes: &[u8]) -> io::Result<()> {
        if fs::read(path).is_ok_and(|previous| previous == bytes) {
            return Ok(());
        }
        crate::player_data::atomic_write(path, bytes)
    }
}
