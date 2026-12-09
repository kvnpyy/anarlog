mod commands;
mod error;
mod events;
mod ext;
#[cfg(target_os = "macos")]
mod startup_migration;
mod store;

pub use error::{Error, Result};
pub use events::*;
pub use ext::*;
pub(crate) use store::*;

const PLUGIN_NAME: &str = "updater2";

fn make_specta_builder<R: tauri::Runtime>() -> tauri_specta::Builder<R> {
    tauri_specta::Builder::<R>::new()
        .plugin_name(PLUGIN_NAME)
        .commands(tauri_specta::collect_commands![
            commands::check::<tauri::Wry>,
            commands::download::<tauri::Wry>,
            commands::install_and_relaunch::<tauri::Wry>,
            commands::is_downloaded::<tauri::Wry>,
            commands::set_automatic_updates_enabled::<tauri::Wry>,
            commands::set_meeting_active::<tauri::Wry>,
            commands::maybe_emit_updated::<tauri::Wry>,
        ])
        .events(tauri_specta::collect_events![
            events::UpdateAvailableEvent,
            events::UpdateDownloadingEvent,
            events::UpdateDownloadProgressEvent,
            events::UpdateDownloadFailedEvent,
            events::UpdateReadyEvent,
            events::UpdatedEvent,
        ])
        .error_handling(tauri_specta::ErrorHandlingMode::Result)
}

pub fn init<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let specta_builder = make_specta_builder();

    tauri::plugin::Builder::new(PLUGIN_NAME)
        .invoke_handler(specta_builder.invoke_handler())
        .setup(move |app, _api| {
            specta_builder.mount_events(app);

            #[cfg(target_os = "macos")]
            match startup_migration::maybe_schedule_legacy_bundle_rename_on_launch(app) {
                Ok(true) => std::process::exit(0),
                Ok(false) => {}
                Err(err) => tracing::error!("failed to schedule legacy bundle rename: {}", err),
            }

            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut install_at_open = true;
                loop {
                    install_at_open = check_and_download(&handle, install_at_open).await;
                    tokio::time::sleep(std::time::Duration::from_secs(30 * 60)).await;
                }
            });

            Ok(())
        })
        .build()
}

// Takes the install-at-open intent and returns it for the next tick. A cache
// that was already downloaded installs now. A download that finishes during
// this pass stays cached and keeps the intent, so the Restart button can
// apply it before a later tick does. A meeting deferral or a transient
// check/download/install failure preserves the intent too.
async fn check_and_download<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    install_at_open: bool,
) -> bool {
    if cfg!(debug_assertions) {
        return false;
    }

    let updater2 = app.updater2();

    match updater2.automatic_updates_enabled() {
        Ok(true) => {}
        Ok(false) => return false,
        Err(e) => {
            tracing::error!("automatic_update_policy_read_failed: {}", e);
            return false;
        }
    }

    // A dropped connection is the usual failure: the same outage takes down
    // other HTTPS calls, and the next 30-minute tick tries again. Retry a
    // short burst so a blip still lands on this pass, and keep a remaining
    // transport failure at warn so it does not look like a broken feed.
    // Never install (which restarts the app) or download while a meeting is
    // being recorded; the next tick retries after the meeting.
    const CHECK_ATTEMPTS: u32 = 3;
    let mut attempt = 0;
    let version = loop {
        if updater2.meeting_active() {
            tracing::info!("automatic_update_deferred_meeting_active");
            return install_at_open;
        }

        attempt += 1;
        match updater2.check().await {
            Ok(Some(version)) => break version,
            Ok(None) => return false,
            Err(error) if is_transient_check_failure(&error) && attempt < CHECK_ATTEMPTS => {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
            Err(error) => {
                if is_transient_check_failure(&error) {
                    tracing::warn!("update_check_failed: {}", error);
                } else {
                    tracing::error!("update_check_failed: {}", error);
                }
                return install_at_open;
            }
        }
    };

    // A meeting may have started while the check was in flight.
    if updater2.meeting_active() {
        tracing::info!("automatic_update_deferred_meeting_active");
        return install_at_open;
    }

    // install_and_relaunch re-checks the release feed before applying the bin,
    // so it can fail transiently just like check/download; keep the intent so
    // a later tick retries instead of disabling auto-install for the session.
    if install_at_open && updater2.has_cached_update(&version) {
        if let Err(e) = updater2.install_and_relaunch(&version).await {
            tracing::error!("cached_update_install_failed: {}", e);
            return true;
        }
        return false;
    }

    if let Err(e) = updater2.download(&version).await {
        tracing::error!("update_download_failed: {}", e);
        return install_at_open;
    }

    // Leave a download that just finished for the Restart button. Installing
    // in this same pass restarts the app while that button is on screen.
    // The next tick installs the cache if it is still the current release.
    true
}

// Transport and "the endpoint did not return a release" failures are retried
// by this pass and by the 30-minute tick. A feed the updater cannot parse, or
// a platform the feed does not list, is a real release problem.
fn is_transient_check_failure(error: &crate::Error) -> bool {
    match error {
        crate::Error::Updater(tauri_plugin_updater::Error::Reqwest(request)) => {
            request.is_timeout()
                || request.is_connect()
                || request.is_request()
                || request.is_body()
                || request.is_redirect()
        }
        crate::Error::Updater(tauri_plugin_updater::Error::ReleaseNotFound) => true,
        _ => false,
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn export_types() {
        const OUTPUT_FILE: &str = "./js/bindings.gen.ts";

        make_specta_builder::<tauri::Wry>()
            .export(
                specta_typescript::Typescript::default()
                    .formatter(specta_typescript::formatter::prettier)
                    .bigint(specta_typescript::BigIntExportBehavior::Number),
                OUTPUT_FILE,
            )
            .unwrap();

        let content = std::fs::read_to_string(OUTPUT_FILE).unwrap();
        std::fs::write(OUTPUT_FILE, format!("// @ts-nocheck\n{content}")).unwrap();
    }

    #[test]
    fn unreachable_feed_is_transient() {
        let error = crate::Error::Updater(tauri_plugin_updater::Error::ReleaseNotFound);
        assert!(is_transient_check_failure(&error));
    }

    #[test]
    fn missing_platform_is_a_feed_problem() {
        let error = crate::Error::Updater(tauri_plugin_updater::Error::TargetsNotFound(vec![
            "darwin-aarch64".to_string(),
        ]));
        assert!(!is_transient_check_failure(&error));
    }

    #[test]
    fn updater_misconfiguration_is_a_feed_problem() {
        let error = crate::Error::Updater(tauri_plugin_updater::Error::EmptyEndpoints);
        assert!(!is_transient_check_failure(&error));
    }
}
