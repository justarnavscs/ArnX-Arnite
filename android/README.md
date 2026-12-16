# Arnite for Android

The launcher opens only https://www.arnite.me/ through the user's browser. AndroidX supplies the Custom Tabs session used for the Trusted Web Activity. The browser checks the website's Digital Asset Links statement. An unsupported browser or unsuccessful verification can result in a visible address bar. No WebView, JavaScript bridge, device identifiers or Android permissions are needed. Web changes arrive on the next online navigation. A native update requires a larger versionCode, the original signing identity and a new install over the old APK.

## Build a release

Use Linux with Java 21, zip, unzip, Android platform 36 and build tools 36.0.0. Set ANDROID_HOME to the SDK root. Set ARNITE_LIBS to an absolute directory containing these unmodified upstream files. The script verifies their digests against checksums before use.

- [browser.aar](https://dl.google.com/dl/android/maven2/androidx/browser/browser/1.10.0/browser-1.10.0.aar)
- [core.aar](https://dl.google.com/dl/android/maven2/androidx/core/core/1.17.0/core-1.17.0.aar)
- [annotation-jvm.jar](https://dl.google.com/dl/android/maven2/androidx/annotation/annotation-jvm/1.9.1/annotation-jvm-1.9.1.jar)
- [kotlin.jar](https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.2.21/kotlin-stdlib-2.2.21.jar)
- [ecj.jar](https://repo.maven.apache.org/maven2/org/eclipse/jdt/ecj/3.42.0/ecj-3.42.0.jar)

Keep the PKCS12 keystore (alias arnite) and its password file outside the repository. Export their absolute paths as ARNITE_KEYSTORE and ARNITE_PASSWORD_FILE. Run `bash android/build.sh` from the repository root. The script compiles, shrinks, aligns, signs and verifies the APK. Review and publish the APK, checksum and public association file together. Never commit private signing files or store them in a web deployment.

On a device, install the APK, open it with a compatible browser, check origin verification, navigate to a separate site and check that the address bar reappears. Test an online opening followed by an offline opening, login callbacks, return navigation and upgrading in place.
