#!/usr/bin/env bash
# Install Android SDK prerequisites and set up Capacitor Android build environment
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "[1] Checking prerequisites..."
java -version 2>&1 | head -1

# Install Android SDK command line tools if not present
if [ ! -d "$HOME/Android/Sdk" ]; then
  echo "[2] Installing Android SDK..."
  mkdir -p "$HOME/Android/Sdk/cmdline-tools"
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  wget -q https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip -O "$TMP_DIR/cmdline-tools.zip"
  unzip -q "$TMP_DIR/cmdline-tools.zip" -d "$TMP_DIR"
  mv "$TMP_DIR/cmdline-tools" "$HOME/Android/Sdk/cmdline-tools/latest"
  export ANDROID_HOME="$HOME/Android/Sdk"
  export PATH="$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools"
  yes | sdkmanager --licenses
  sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
fi

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"

echo "[3] Installing dependencies and syncing Capacitor Android..."
cd "$SCRIPT_DIR"
npm install
export CAPACITOR_TELEMETRY_DISABLED=1
export ANDROID_DAILY_OVERRIDES=1
npm run build
npx cap sync android

# Gradle 8.14.x requires JDK 17-21. Auto-detect JDK 17 or 21, or install JDK 17.
if [ -z "${JAVA_HOME:-}" ] || java -version 2>&1 | grep -qE '"2[2-9]'; then
  JDK17=$(ls -d /usr/lib/jvm/java-17-openjdk* 2>/dev/null | head -1 || true)
  JDK21=$(ls -d /usr/lib/jvm/java-21-openjdk* 2>/dev/null | head -1 || true)
  if [ -n "$JDK21" ]; then
    export JAVA_HOME="$JDK21"
  elif [ -n "$JDK17" ]; then
    export JAVA_HOME="$JDK17"
  else
    echo "Installing JDK 17 (Gradle requires JDK 17-21)..."
    if command -v pacman &>/dev/null; then
      sudo pacman -S --noconfirm jdk17-openjdk
    elif command -v apt-get &>/dev/null; then
      sudo apt-get install -y openjdk-17-jdk
    fi
    JDK17=$(ls -d /usr/lib/jvm/java-17-openjdk* 2>/dev/null | head -1 || true)
    if [ -z "$JDK17" ]; then
      echo "ERROR: Could not install JDK 17. Install it manually and set JAVA_HOME."
      exit 1
    fi
    export JAVA_HOME="$JDK17"
  fi
  echo "Using JAVA_HOME=$JAVA_HOME"
fi

if [ -n "${JAVA_HOME:-}" ]; then
  GP="android/gradle.properties"
  touch "$GP"
  grep -v '^org.gradle.java.home=' "$GP" > "$GP.tmp" 2>/dev/null || true
  mv "$GP.tmp" "$GP"
  echo "org.gradle.java.home=$JAVA_HOME" >> "$GP"
  echo "Pinned Gradle JDK in $GP -> $JAVA_HOME"
fi

echo "[4] Writing android/local.properties..."
echo "sdk.dir=$ANDROID_HOME" > android/local.properties

echo "[5] Release keystore..."
KEYSTORE="android/grimoire-release.keystore"
if [ ! -f "$KEYSTORE" ]; then
  if [ -z "${GRIMOIRE_KEYSTORE_PASSWORD:-}" ]; then
    echo "Skipping release keystore generation (set GRIMOIRE_KEYSTORE_PASSWORD to generate one)."
  else
    keytool -genkeypair -v \
      -keystore "$KEYSTORE" \
      -alias grimoire \
      -keyalg RSA -keysize 2048 -validity 10000 \
      -storepass:env GRIMOIRE_KEYSTORE_PASSWORD \
      -keypass:env GRIMOIRE_KEYSTORE_PASSWORD \
      -dname "CN=Grimoire,O=LoudMumble,L=San Francisco,ST=California,C=US"
    chmod 600 "$KEYSTORE"
    echo "Keystore created at $KEYSTORE — back it up safely for future updates."
  fi
else
  echo "Keystore already exists at $KEYSTORE, skipping generation."
fi

echo ""
echo "Android setup complete!"
echo "   To build a signed release APK: GRIMOIRE_KEYSTORE_PASSWORD=<pass> make package-android"
echo "   To build a debug APK:          cd android && ./gradlew assembleDebug"