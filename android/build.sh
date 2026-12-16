#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ARNITE_KEYSTORE:?point to the private PKCS12 file}" "${ARNITE_PASSWORD_FILE:?point to password file}"
bt="${BUILD_TOOLS:-$ANDROID_HOME/build-tools/36.0.0}"
platform="${ANDROID_JAR:-$ANDROID_HOME/platforms/android-36/android.jar}"
libraries="${ARNITE_LIBS:?directory with the verified dependencies listed in android/checksums}"
(cd "$libraries" && sha256sum -c "$OLDPWD/android/checksums")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{classes,res/drawable-nodpi,dex} public/{downloads,.well-known}
cp public/icons/icon-192.png "$work/res/drawable-nodpi/arnite.png"
for pkg in core browser; do unzip -p "$libraries/$pkg.aar" classes.jar > "$work/$pkg.jar"; done
java -jar "$libraries/ecj.jar" -1.8 -bootclasspath "$platform" -proc:none -g:none -d "$work/classes" -cp "$work/browser.jar:$work/core.jar:$libraries/annotation-jvm.jar:$libraries/kotlin.jar" android/Launcher.java
(cd "$work/classes" && zip -qr ../app.jar .)
java -cp "$bt/lib/d8.jar" com.android.tools.r8.R8 --release --min-api 26 --lib "$platform" --pg-conf android/rules.pro --output "$work/dex" "$work"/{app,core,browser}.jar "$libraries"/{annotation-jvm,kotlin}.jar
"$bt/aapt2" compile --dir "$work/res" -o "$work/resources.zip"
"$bt/aapt2" link -o "$work/base.apk" -I "$platform" --manifest android/AndroidManifest.xml "$work/resources.zip"
mkdir -p "$work/dex/META-INF"
cp android/NOTICE.txt "$work/dex/META-INF/NOTICE.txt"
(cd "$work/dex" && zip -q ../base.apk classes.dex META-INF/NOTICE.txt)
"$bt/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"
apk=public/downloads/Arnite.apk
"$bt/apksigner" sign --v4-signing-enabled false --ks "$ARNITE_KEYSTORE" --ks-pass "file:$ARNITE_PASSWORD_FILE" --ks-key-alias arnite --out "$apk" "$work/aligned.apk"
"$bt/apksigner" verify --verbose --print-certs "$apk" | tee "$work/verified"
fingerprint=$(awk '/certificate SHA-256 digest:/ {print toupper($NF)}' "$work/verified" | sed 's/../&:/g;s/:$//')
[[ "${#fingerprint}" == 95 ]]
printf '[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"me.arnite.studio","sha256_cert_fingerprints":["%s"]}}]\n' "$fingerprint" > public/.well-known/assetlinks.json
(cd public/downloads && sha256sum Arnite.apk > Arnite.apk.sha256)
