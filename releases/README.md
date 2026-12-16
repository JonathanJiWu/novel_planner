# Novel Architect for Android

**[novel-architect.apk](https://github.com/JonathanJiWu/novel_planner/raw/main/releases/novel-architect.apk)**: version 1.4.0 (version code 6)

| | |
|---|---|
| Requires | Android 7.0 (API 24) or later, with Android System WebView kept up to date |
| Size | 3.2 MB |
| SHA-256 | `67d72e2c895a2b9e00e76b2545d57c73ebb88d20c7040d202dc7be23a7cb05df` |
| Signing certificate (SHA-256) | `6e:f3:29:32:77:cf:76:bc:7f:0b:a1:70:c1:04:1f:02:60:3a:c7:2b:ae:0d:9b:26:30:ce:90:40:2a:ac:03:00` |
| Application ID | `io.github.jonathanjiwu.novelarchitect` |

Install it as described in the main [README](../README.md#get-the-android-app): open the file on the phone, allow installs from that source when asked, and choose **Install anyway** if Play Protect does not recognize the developer.

To check a download on a computer: `sha256sum novel-architect.apk` should print the SHA-256 above, and `apksigner verify --print-certs novel-architect.apk` (Android SDK build tools) should show the signing certificate above.

Version 1.4.0 installs over earlier versions and keeps your work. One question at a time now shows every question in full before the answer (what it means, how to approach it, the points to cover, strong and weak answers, an example, and your earlier answers it builds on). Answering by voice comes first: **Speak or type your answer** opens a full-screen space for your keyboard's microphone (Gboard voice typing or Rambler, for example) with the question and its guidance, and **Next question** carries a round on from there. The screen also stays on while the app is open (menu › Screen turns this off); no permission is needed. If you use an account on several devices, update the app on each of them: versions 1.2.2 and earlier do not know about alternatives and consistency judgments, and saving from them drops those two parts of the project.

Earlier: 1.3.0 added the Master Blueprint (the plan in the fourteen parts of readme.txt §7, on screen and in every export), a fate for every idea, alternatives weighed with their trade-offs, consistency checks between linked decisions, and one question at a time. 1.2.2 brought larger text and a Text size setting (menu › Text size), and optional accounts with cloud sync through this project's Supabase (sign in from the menu); Google and GitHub buttons appear as they are turned on in Supabase, without a new app version.

The APK packages the `web/` folder of the same commit, so it behaves like the website. Build it yourself with the steps in the [developer guide](../docs/developer-guide.md#build-the-android-app-yourself); release builds must be signed with the same key for Android to install them as updates.
