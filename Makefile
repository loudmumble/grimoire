.PHONY: all install build build-rust build-electron build-all dev dev-electron package appimage package-linux package-mac package-win package-android package-android-bundle install-system uninstall test test-e2e test-e2e-headed lint clean help

SHELL := /bin/bash
APP_NAME := grimoire
INSTALL_DIR := /usr/local/bin
LIB_DIR := /usr/local/lib/$(APP_NAME)
DESKTOP_FILE := /usr/share/applications/$(APP_NAME).desktop

# Gradle 8.x needs JDK 17-21; the system default may be too new (e.g. JDK 26 ->
# "Unsupported class file major version 70"). Pick a compatible JDK if present,
# else fall back to the caller's JAVA_HOME.
ANDROID_JDK := $(firstword $(wildcard /usr/lib/jvm/java-21-openjdk* /usr/lib/jvm/java-17-openjdk* $(HOME)/.local/jdk-21))
JAVA_FOR_GRADLE := $(if $(ANDROID_JDK),$(ANDROID_JDK),$(JAVA_HOME))

all: build-all

install:
	npm install

build:
	npm run build

build-rust:
	npm run build:rust

build-electron:
	npm run build:electron

build-all:
	npm run build:all

dev:
	npm run dev

dev-electron:
	npm run dev:electron

package:
	npm run build:all && npx electron-builder --linux

package-linux:
	npm run build:all && npx electron-builder --linux

package-mac:
	npm run build:all && npx electron-builder --mac

package-win:
	npm run build:all && npx electron-builder --win

# Android — single reproducible build. ALWAYS rebuilds the web bundle and
# re-syncs it into the native project first, so the APK can never ship a stale
# UI (the root cause of past "mobile looks wrong" reports). Signing requires
# GRIMOIRE_KEYSTORE_PASSWORD in the environment (see android/app/build.gradle).
package-android:
	npm run build && npx cap sync android
	cd android && JAVA_HOME="$(JAVA_FOR_GRADLE)" ./gradlew assembleRelease
	@APK=$$(ls -t android/app/build/outputs/apk/release/*.apk 2>/dev/null | head -1); \
	if [ -z "$$APK" ]; then echo "No release APK produced"; exit 1; fi; \
	echo "Verifying signature: $$APK"; \
	APKSIGNER=$$(ls -d "$${ANDROID_HOME:-$$HOME/Android/Sdk}"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1); \
	PATH="$(JAVA_FOR_GRADLE)/bin:$$PATH" "$$APKSIGNER" verify --verbose "$$APK" | head -5; \
	echo "Android release APK: $$APK"

package-android-bundle:
	npm run build && npx cap sync android
	cd android && JAVA_HOME="$(JAVA_FOR_GRADLE)" ./gradlew bundleRelease
	@echo "Android App Bundle (.aab) in android/app/build/outputs/bundle/release/"

appimage: build-all
	@echo "Building AppImage..."
	npx electron-builder --linux AppImage
	@echo "AppImage built in release/"

test:
	npm test

test-e2e: build-all
	@if command -v xvfb-run >/dev/null 2>&1; then \
		xvfb-run -a npm run test:e2e; \
	else \
		npm run test:e2e; \
	fi

test-e2e-headed: build-all
	npm run test:e2e

lint:
	npm run lint

preview:
	npm run preview

install-system: build-all
	@echo "Building self-contained Linux app..."
	npx electron-builder --linux dir -c.linux.target=dir
	@if [ ! -x release/linux-unpacked/$(APP_NAME) ]; then echo "release/linux-unpacked/$(APP_NAME) not found"; exit 1; fi
	@echo "Installing $(APP_NAME) system-wide..."
	sudo rm -rf $(LIB_DIR)
	sudo mkdir -p $(LIB_DIR)
	sudo cp -r release/linux-unpacked/* $(LIB_DIR)/
	echo '#!/usr/bin/env bash' | sudo tee $(INSTALL_DIR)/$(APP_NAME) > /dev/null
	echo 'exec $(LIB_DIR)/$(APP_NAME) "$$@"' | sudo tee -a $(INSTALL_DIR)/$(APP_NAME) > /dev/null
	sudo chmod +x $(INSTALL_DIR)/$(APP_NAME)
	sudo mkdir -p /usr/share/applications /usr/share/pixmaps /usr/share/icons/hicolor/scalable/apps
	test -f public/grimoire.svg && sudo cp public/grimoire.svg /usr/share/pixmaps/$(APP_NAME).svg && sudo cp public/grimoire.svg /usr/share/icons/hicolor/scalable/apps/$(APP_NAME).svg || true
	echo '[Desktop Entry]' | sudo tee $(DESKTOP_FILE) > /dev/null
	echo 'Name=Grimoire' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'Comment=Markdown knowledge base' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'Exec=$(INSTALL_DIR)/$(APP_NAME) %F' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'Icon=$(APP_NAME)' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'Terminal=false' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'Type=Application' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'Categories=Office;TextEditor;Development;' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'MimeType=text/markdown;text/plain;' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	echo 'StartupWMClass=$(APP_NAME)' | sudo tee -a $(DESKTOP_FILE) > /dev/null
	sudo update-desktop-database /usr/share/applications 2>/dev/null || true
	@echo "$(APP_NAME) installed to $(INSTALL_DIR)/$(APP_NAME)"

uninstall:
	@echo "Uninstalling $(APP_NAME)..."
	sudo rm -f $(INSTALL_DIR)/$(APP_NAME)
	sudo rm -rf $(LIB_DIR)
	sudo rm -f $(DESKTOP_FILE)
	sudo rm -f /usr/share/pixmaps/$(APP_NAME).svg
	sudo rm -f /usr/share/icons/hicolor/scalable/apps/$(APP_NAME).svg
	sudo update-desktop-database /usr/share/applications 2>/dev/null || true
	@echo "$(APP_NAME) uninstalled"

clean:
	rm -rf node_modules dist release electron-dist src-rust/target

help:
	@echo "$(APP_NAME) build targets:"
	@echo ""
	@echo "  make build          Build frontend only"
	@echo "  make build-rust     Build Rust NAPI module"
	@echo "  make build-electron Build Electron main process"
	@echo "  make build-all      Build everything (frontend + Rust + Electron)"
	@echo "  make package        Build Electron packages (AppImage + deb)"
	@echo "  make package-linux  Build Linux packages (AppImage + deb)"
	@echo "  make package-mac    Build macOS packages (dmg + zip)"
	@echo "  make package-win    Build Windows packages (NSIS installer + portable)"
	@echo "  make appimage       Build AppImage only"
	@echo "  make install-system Install to /usr/local (requires sudo, Linux only)"
	@echo "  make uninstall      Remove system installation (Linux only)"
	@echo "  make dev            Start Vite dev server"
	@echo "  make dev-electron   Start Electron dev mode"
	@echo "  make test           Run tests"
	@echo "  make test-e2e       Run E2E tests (Playwright)"
	@echo "  make test-e2e-headed Run E2E tests with visible browser"
	@echo "  make lint           Run linter"
	@echo "  make clean          Remove build artifacts"
	@echo ""
	@echo "Cross-compilation:"
	@echo "  TARGET=x86_64-pc-windows-msvc make build-rust   # Windows"
	@echo "  TARGET=aarch64-apple-darwin make build-rust     # macOS ARM"
	@echo ""
	@echo "Platform-specific:"
	@echo "  Arch Linux: makepkg -si (uses PKGBUILD)"
	@echo "  Debian/Ubuntu: ./install.sh or make install-system"
	@echo "  Android: ./setup-android.sh"