//! Leaf module holding the release package version so `native/Cargo.toml` bumps
//! only recompile this single tiny CGU instead of invalidating 30k+ lines of UI code.

#[inline(never)]
pub fn pkg_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[inline(never)]
pub fn app_version() -> u32 {
    rooftop_core::protocol::parse_major_version(pkg_version())
}
