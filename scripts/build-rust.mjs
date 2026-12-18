#!/usr/bin/env node
/**
 * Cross-platform Rust NAPI build script.
 *
 * Detects the current platform and builds the Rust NAPI module
 * with the correct output filename:
 *   - Linux:   libgrimoire_lib.so  → grimoire_rust.node
 *   - macOS:   libgrimoire_lib.dylib → grimoire_rust.node
 *   - Windows: grimoire_lib.dll    → grimoire_rust.node
 *
 * Usage: node scripts/build-rust.mjs
 *
 * For cross-compilation, set TARGET environment variable:
 *   TARGET=x86_64-pc-windows-msvc npm run build:rust
 *   TARGET=aarch64-apple-darwin npm run build:rust
 */

import { execFileSync } from "child_process";
import { cpSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { platform, arch } from "process";

const PROJECT_ROOT = join(import.meta.dirname, "..");
const RUST_DIR = join(PROJECT_ROOT, "src-rust");
const OUT_DIR = join(PROJECT_ROOT, "electron-dist");

// Ensure output directory exists
if (!existsSync(OUT_DIR)) {
  mkdirSync(OUT_DIR, { recursive: true });
}

const target = process.env.TARGET; // e.g. "x86_64-pc-windows-msvc"
const isCross = !!target;

// Determine the Rust target triple and output filename
function getPlatformConfig() {
  // If TARGET is set, use it for cross-compilation
  if (target) {
    if (target.includes("windows")) {
      return { target, libName: "grimoire_lib.dll", cargoDir: target };
    } else if (target.includes("apple") || target.includes("darwin")) {
      return { target, libName: "libgrimoire_lib.dylib", cargoDir: target };
    } else {
      return { target, libName: "libgrimoire_lib.so", cargoDir: target };
    }
  }

  // Native build — detect current platform
  if (platform === "win32") {
    return { target: null, libName: "grimoire_lib.dll", cargoDir: "release" };
  } else if (platform === "darwin") {
    return { target: null, libName: "libgrimoire_lib.dylib", cargoDir: "release" };
  } else {
    return { target: null, libName: "libgrimoire_lib.so", cargoDir: "release" };
  }
}

const config = getPlatformConfig();

console.log(`Building Rust NAPI module...`);
console.log(`  Platform: ${platform}/${arch}`);
console.log(`  Target: ${config.target || "native"}`);
console.log(`  Output: ${config.libName}`);

// Build the Rust library.
//
// On macOS with MAC_UNIVERSAL=1 (set by the release workflow) the module is
// built for both Apple Silicon and Intel and merged with lipo, because
// electron-builder packages the x64 and arm64 apps from one host and both get
// the same grimoire_rust.node. Needs: rustup target add aarch64-apple-darwin x86_64-apple-darwin
const macUniversal = !isCross && platform === "darwin" && process.env.MAC_UNIVERSAL === "1";
const MAC_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"];

function cargoBuild(targetTriple) {
  const cargoArgs = ["build", "--release", "--features", "napi", "--lib"];
  if (targetTriple) cargoArgs.push("--target", targetTriple);
  console.log(`  Command: cargo ${cargoArgs.join(" ")}`);
  execFileSync("cargo", cargoArgs, { cwd: RUST_DIR, stdio: "inherit" });
  const dir = targetTriple
    ? join(RUST_DIR, "target", targetTriple, "release")
    : join(RUST_DIR, "target", "release");
  return join(dir, config.libName);
}

let srcLib;
try {
  if (macUniversal) {
    const libs = MAC_TARGETS.map((t) => cargoBuild(t));
    const missing = libs.find((l) => !existsSync(l));
    if (missing) throw new Error(`Built library not found at ${missing}`);
    srcLib = join(RUST_DIR, "target", config.libName);
    execFileSync("lipo", ["-create", "-output", srcLib, ...libs], { stdio: "inherit" });
    console.log(`  Universal (arm64 + x86_64): ${srcLib}`);
  } else {
    srcLib = cargoBuild(config.target);
  }
} catch (err) {
  console.error("Rust build failed. Continuing without native module.", err instanceof Error ? err.message : "");
  console.error("AI features (semantic search) will fall back to JavaScript implementation.");
  process.exit(0); // Don't fail the whole build — JS fallback exists
}

if (!existsSync(srcLib)) {
  console.error(`Built library not found at ${srcLib}`);
  console.error("AI features will fall back to JavaScript implementation.");
  process.exit(0);
}

// Copy to electron-dist as grimoire_rust.node
const destNode = join(OUT_DIR, "grimoire_rust.node");
cpSync(srcLib, destNode);
console.log(`  Copied: ${srcLib} → ${destNode}`);

// Also copy to project root for dev mode (electron/ipc/*.ts uses require("../grimoire_rust.node"))
const devNode = join(PROJECT_ROOT, "grimoire_rust.node");
cpSync(srcLib, devNode);
console.log(`  Copied: ${srcLib} → ${devNode}`);

console.log("Rust NAPI build complete.");