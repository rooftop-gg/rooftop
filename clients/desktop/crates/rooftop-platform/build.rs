fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "macos" {
        println!("cargo:rerun-if-changed=src/mac_notifications.m");
        cc::Build::new()
            .file("src/mac_notifications.m")
            .flag("-fobjc-arc")
            .compile("rooftop_mac_notifications");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
    }
}
