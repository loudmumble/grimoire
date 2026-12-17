// The NAPI module's `napi_*` symbols come from the Node/Electron host at load
// time. Linux shared objects allow undefined symbols and Windows resolves them
// dynamically (napi-sys), but the macOS linker rejects them unless told to look
// them up at runtime. This is the same flag napi-build sets.
fn main() {
    let napi = std::env::var_os("CARGO_FEATURE_NAPI").is_some();
    let macos = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos");
    if napi && macos {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-undefined,dynamic_lookup");
    }
}
