// The Node module is the only caller, so without it everything looks unused.
#![cfg_attr(not(feature = "napi"), allow(dead_code))]

mod commands;
#[cfg(feature = "napi")]
pub mod node_bridge;
