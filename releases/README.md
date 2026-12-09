# Novel Architect for Android

**[novel-architect.apk](https://github.com/JonathanJiWu/novel_planner/raw/main/releases/novel-architect.apk)**: version 1.2.0 (version code 2)

| | |
|---|---|
| Requires | Android 7.0 (API 24) or later, with Android System WebView kept up to date |
| Size | 3.2 MB |
| SHA-256 | `71d0dee0b396cd2a150b31291daec81d6db956123394a4b326dfe0f9d5d8bf8d` |
| Signing certificate (SHA-256) | `6e:f3:29:32:77:cf:76:bc:7f:0b:a1:70:c1:04:1f:02:60:3a:c7:2b:ae:0d:9b:26:30:ce:90:40:2a:ac:03:00` |
| Application ID | `io.github.jonathanjiwu.novelarchitect` |

Install it as described in the main [README](../README.md#android-app): open the file on the phone, allow installs from that source when asked, and choose **Install anyway** if Play Protect does not recognize the developer.

To check a download on a computer: `sha256sum novel-architect.apk` should print the SHA-256 above, and `apksigner verify --print-certs novel-architect.apk` (Android SDK build tools) should show the signing certificate above.

Version 1.2.0 installs over 1.1.0 and keeps your work. It adds optional accounts with cloud sync, which turn on when `web/supabase-config.json` is filled in (see the README).

The APK packages the `web/` folder of the same commit, so it behaves like the website. Build it yourself with the steps in the README; release builds must be signed with the same key for Android to install them as updates.
