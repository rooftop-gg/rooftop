fn main() {
    println!("cargo:rerun-if-changed=../../resources/icon.ico");
    println!("cargo:rerun-if-changed=Cargo.toml");

    // Embed icon.ico + Windows PE version metadata into Rooftop.exe on Windows targets
    // (skipped only during Linux check-only `GPUI_RENDER_ALLOW_MISSING_DXBC=1 cargo xwin check`).
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        // Expose NVIDIA Optimus / AMD Switchable dGPU hints in the PE export directory of
        // `rooftop-native.exe` (`GetProcAddress` requires explicit `/EXPORT:...,DATA`).
        println!("cargo:rustc-link-arg-bin=rooftop-native=/EXPORT:NvOptimusEnablement,DATA");
        println!(
            "cargo:rustc-link-arg-bin=rooftop-native=/EXPORT:AmdPowerXpressRequestHighPerformance,DATA"
        );
    }
    // WebRTC's Mac video code calls Objective-C categories (`+[NSString stringForStdString:]`):
    // `-ObjC` and `-weak_framework ScreenCaptureKit` must be passed on the final binary link too
    // because Cargo does not propagate library `rustc-link-arg` flags to downstream binaries.
    if target_os == "macos" {
        println!("cargo:rustc-link-arg=-ObjC");
        println!("cargo:rustc-link-arg=-weak_framework");
        println!("cargo:rustc-link-arg=ScreenCaptureKit");
        println!("cargo:rustc-link-lib=framework=CoreMedia");
        println!("cargo:rustc-link-lib=framework=CoreAudio");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
    }
    // libwebrtc's desktop capturer (X11 continuous capture) brings its Wayland portal code with it,
    // which calls GLib/GIO: without them the Linux binary does not link.
    if target_os == "linux" {
        for lib in ["gio-2.0", "gobject-2.0", "glib-2.0"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
    }
    if target_os == "windows" && std::env::var("GPUI_RENDER_ALLOW_MISSING_DXBC").is_err() {
        let mut res = winresource::WindowsResource::new();
        let ico = std::path::Path::new("../../resources/icon.ico");
        if ico.exists() {
            res.set_icon(ico.to_str().unwrap_or("../../resources/icon.ico"));
        }
        res.set("ProductName", "Rooftop");
        res.set("FileDescription", "Rooftop");
        res.set("CompanyName", "Solar Beam SAS");
        res.set("LegalCopyright", "Copyright 2026 Solar Beam SAS");
        // Note: gpui-ce's default `windows-manifest` feature already embeds PerMonitorV2
        // `RT_MANIFEST` (ID 24/1) into `gpui.lib`; embedding a second manifest fails `lld-link`.
        if let Err(err) = res.compile() {
            println!("cargo:warning=winresource skipped: {err}");
        }
    }
}
