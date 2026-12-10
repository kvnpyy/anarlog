use tauri::{
    AppHandle, Result,
    menu::{MenuItem, MenuItemKind},
};
use tauri_plugin_misc::MiscPluginExt;
use tauri_plugin_shell::ShellExt;

use super::MenuItemHandler;

pub struct HelpContactSupport;

impl MenuItemHandler for HelpContactSupport {
    const ID: &'static str = "anlg_help_contact_support";

    fn build(app: &AppHandle<tauri::Wry>) -> Result<MenuItemKind<tauri::Wry>> {
        let item = MenuItem::with_id(app, Self::ID, "Contact Support", true, None::<&str>)?;
        Ok(MenuItemKind::MenuItem(item))
    }

    fn handle(app: &AppHandle<tauri::Wry>) {
        let version = app.package_info().version.to_string();
        let platform = std::env::consts::OS;
        let commit = app.misc().get_git_hash();

        let subject = urlencoding::encode("Acorn support");
        let body_text = format!(
            "\n\n---\nVersion: {}\nOS: {}\nCommit: {}",
            version, platform, commit
        );
        let body = urlencoding::encode(&body_text);

        let mailto_url = format!(
            "mailto:hello@useacorn.app?subject={}&body={}",
            subject, body
        );

        if let Err(error) = app.shell().open(&mailto_url, None) {
            tracing::warn!(%error, "failed to open mailto link");
        }
    }
}
