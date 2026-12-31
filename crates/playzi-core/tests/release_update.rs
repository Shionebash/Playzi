//! Opt-in network smoke test. Does not launch the downloaded installer.
#![cfg(all(target_os = "windows", target_arch = "x86_64"))]

use playzi_core::updater::{
    DEFAULT_GITHUB_REPO, check_latest_release, download_release_asset, verify_asset_sha256,
};

#[tokio::test]
#[ignore = "uses public GitHub release and a dedicated LOCALAPPDATA directory"]
async fn public_windows_update() {
    let expected = std::env::var("PLAYZI_TEST_RELEASE").unwrap();
    let root = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
    assert!(root.ends_with("target/release-update-test"));
    let previous = std::env::var("PLAYZI_TEST_PREVIOUS").unwrap();
    let check = check_latest_release(DEFAULT_GITHUB_REPO, &previous)
        .await
        .unwrap();
    assert!(check.update_available);
    let release = check.release.unwrap();
    assert_eq!(release.version, expected);
    assert_eq!(release.asset_name, format!("Playzi_{expected}_x64-setup.exe"));
    let file = download_release_asset(
        &release.download_url,
        &release.asset_name,
        release.asset_size,
        |_, _, _| {},
    )
    .await
    .unwrap();
    assert_eq!(file.metadata().unwrap().len(), release.asset_size);
    verify_asset_sha256(&file, release.sha256_url.as_deref().unwrap())
        .await
        .unwrap();
    assert!(
        !check_latest_release(DEFAULT_GITHUB_REPO, &expected)
            .await
            .unwrap()
            .update_available
    );
}
