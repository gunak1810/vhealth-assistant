# vHealth Assistant

Dynamic Chrome Extension + Userscript bundle for `vhealth.saveetha.com` and `mias.smc.saveetha.com`.

## Install Chrome Extension (Auto-Updates from This Repo)
1. Download or copy the `extension/` folder.
2. Open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked** → select `extension/`.
3. Open **Details** on **vHealth Assistant** and turn on **Allow User Scripts** (Chrome 138+).
4. The extension fetches and injects [`vhealth-assistant.user.js`](https://raw.githubusercontent.com/gunak1810/vhealth-assistant/main/vhealth-assistant.user.js) automatically every 15 minutes (or via **Check & Update from GitHub** in the popup).

## Install via Tampermonkey / Violentmonkey / Safari Userscripts
Install directly from:
https://raw.githubusercontent.com/gunak1810/vhealth-assistant/main/vhealth-assistant.user.js

## Collaborators & Updates
- Collaborators can be added under **Settings → Collaborators** on GitHub.
- Edit files inside `src/`, bump `"version"` in `extension/manifest.json`, and run `python build_userscript.py` (or push directly and let GitHub Actions rebuild `vhealth-assistant.user.js`).
