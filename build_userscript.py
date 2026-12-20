"""Builds the complete single-file vHealth Assistant userscript from source scripts
and optionally creates/updates the GitHub repository for collaborator + auto-update support.

Supports both workspace layouts:
  1. Local split folders: d:\\Mias Assistance\\vheal_src + d:\\Mias Assistance\\vheal assis
  2. Cloned GitHub repo:  ./src + ./extension + ./vhealth-assistant.user.js

Usage:
    python build_userscript.py            # Build userscript locally
    python build_userscript.py --publish  # Build + create/push commit to GitHub repo
"""
import argparse
import base64
import json
import re
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO_OWNER = "gunak1810"
REPO_NAME = "vhealth-assistant"
REPO_BRANCH = "main"
RAW_SCRIPT_URL = f"https://raw.githubusercontent.com/{REPO_OWNER}/{REPO_NAME}/{REPO_BRANCH}/vhealth-assistant.user.js"
REPO_PAGE_URL = f"https://github.com/{REPO_OWNER}/{REPO_NAME}"

if (ROOT / "src").is_dir() and (ROOT / "extension").is_dir():
    SRC_DIR = ROOT / "src"
    EXT_DIR = ROOT / "extension"
    OUT_FILES = [ROOT / "vhealth-assistant.user.js", EXT_DIR / "vhealth-assistant.user.js"]
else:
    SRC_DIR = ROOT
    EXT_DIR = ROOT.parent / "vheal assis"
    OUT_FILES = [EXT_DIR / "vhealth-assistant.user.js"]

SOURCE_JS_FILES = [
    "vhealth_autofile.js",
    "content.js",
    "geo_spoof.js",
    "fast_motion.js",
    "anti_throttling.js",
    "inject_console.js",
    "ai_bridge.js",
]

EXT_FILES = [
    "manifest.json",
    "background.js",
    "popup.html",
    "popup.js",
    "icons/icon16.png",
    "icons/icon48.png",
    "icons/icon128.png",
]

README_MD = f"""# vHealth Assistant

Dynamic Chrome Extension + Userscript bundle for `vhealth.saveetha.com` and `mias.smc.saveetha.com`.

## Install Chrome Extension (Auto-Updates from This Repo)
1. Download or copy the `extension/` folder.
2. Open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked** → select `extension/`.
3. Open **Details** on **vHealth Assistant** and turn on **Allow User Scripts** (Chrome 138+).
4. The extension fetches and injects [`vhealth-assistant.user.js`]({RAW_SCRIPT_URL}) automatically every 15 minutes (or via **Check & Update from GitHub** in the popup).

## Install via Tampermonkey / Violentmonkey / Safari Userscripts
Install directly from:
{RAW_SCRIPT_URL}

## Collaborators & Updates
- Collaborators can be added under **Settings → Collaborators** on GitHub.
- Edit files inside `src/`, bump `"version"` in `extension/manifest.json`, and run `python build_userscript.py` (or push directly and let GitHub Actions rebuild `vhealth-assistant.user.js`).
"""

WORKFLOW_YML = """name: Rebuild Userscript

on:
  push:
    branches: [ main ]
    paths:
      - 'src/**'
      - 'extension/manifest.json'
      - 'extension/icons/icon48.png'
      - 'build_userscript.py'

permissions:
  contents: write

jobs:
  build:
    if: github.actor != 'github-actions[bot]'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - name: Build vhealth-assistant.user.js
        run: python build_userscript.py
      - name: Commit rebuilt userscript if changed
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add vhealth-assistant.user.js extension/vhealth-assistant.user.js
          if ! git diff --cached --quiet; then
            git commit -m "Rebuild vhealth-assistant.user.js"
            git push
          fi
"""

ANTI_THROTTLING_BLOCK = """
  function runAntiThrottling() {
    if (window.__miasAntiThrottled) return;
    window.__miasAntiThrottled = true;
    try { Object.defineProperty(document, 'visibilityState', { get: function () { return 'visible'; }, configurable: true }); } catch (e) {}
    try { Object.defineProperty(document, 'hidden', { get: function () { return false; }, configurable: true }); } catch (e) {}
    try {
      window.requestAnimationFrame = function (cb) { return setTimeout(cb, 16); };
    } catch (e) {}
  }
"""


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8").replace("\r\n", "\n")


def patch_script_injections(src: str) -> str:
    src = re.sub(
        r"\(function \(\) \{\s*"
        r"const script = document\.createElement\('script'\);\s*"
        r"script\.src = chrome\.runtime\.getURL\('anti_throttling\.js'\);\s*"
        r"script\.onload = function \(\) \{ this\.remove\(\); \};\s*"
        r"document\.documentElement\.appendChild\(script\);\s*"
        r"\}\)\(\);",
        "window.__miasExecResource('anti_throttling.js');",
        src,
        count=1,
    )
    src = re.sub(
        r"const script = document\.createElement\('script'\);\s*"
        r"script\.src = chrome\.runtime\.getURL\('inject_console\.js'\);\s*"
        r"script\.onload = function \(\) \{\s*"
        r"this\.remove\(\);[^\n]*\n\s*"
        r"console\.log\([^\n]*\);\s*"
        r"\};\s*"
        r"\(document\.head \|\| document\.documentElement\)\.appendChild\(script\);",
        "window.__miasExecResource('inject_console.js');",
        src,
        count=1,
    )
    src = re.sub(
        r"function ensureAIBridge\(\) \{\s*"
        r"if \(document\.getElementById\('mias-ai-bridge'\)\) return;\s*"
        r"const script = document\.createElement\('script'\);\s*"
        r"script\.id = 'mias-ai-bridge';\s*"
        r"script\.src = chrome\.runtime\.getURL\('ai_bridge\.js'\);\s*"
        r"document\.documentElement\.appendChild\(script\);\s*"
        r"\}",
        "function ensureAIBridge() { window.__miasExecResource('ai_bridge.js'); }",
        src,
        count=1,
    )
    return src


def build_shim(version: str, inject_console: str, ai_bridge: str) -> str:
    return (
        "// ---- Chrome Extension API Compatibility Shim (Userscript MAIN world) ----\n"
        "(function () {\n"
        "  if (window.__miasUserscriptShim) return;\n"
        "  window.__miasUserscriptShim = true;\n"
        + ANTI_THROTTLING_BLOCK +
        "  runAntiThrottling();\n"
        "  var RES = {\n"
        "    'anti_throttling.js': runAntiThrottling,\n"
        "    'inject_console.js': function () {\n" + inject_console.rstrip() + "\n    },\n"
        "    'ai_bridge.js': function () {\n"
        "      if (window.__miasAiBridgeLoaded) return;\n"
        "      window.__miasAiBridgeLoaded = true;\n"
        + ai_bridge.rstrip() + "\n    }\n"
        "  };\n"
        "  window.__miasExecResource = function (name) {\n"
        "    try { if (RES[name]) RES[name](); } catch (e) { console.warn('[MIAS userscript]', name, e); }\n"
        "  };\n"
        "  var PREFIX = 'mias_ext_';\n"
        "  var changeListeners = [];\n"
        "  var msgListeners = [];\n"
        "  function notifyChange(changes) {\n"
        "    if (!changes || !Object.keys(changes).length) return;\n"
        "    changeListeners.slice().forEach(function (fn) {\n"
        "      try { fn(changes, 'local'); } catch (e) {}\n"
        "    });\n"
        "  }\n"
        "  window.addEventListener('storage', function (e) {\n"
        "    if (!e || !e.key || e.key.indexOf(PREFIX) !== 0) return;\n"
        "    var k = e.key.slice(PREFIX.length);\n"
        "    var oldVal, newVal;\n"
        "    try { oldVal = e.oldValue !== null ? JSON.parse(e.oldValue) : undefined; } catch (_) {}\n"
        "    try { newVal = e.newValue !== null ? JSON.parse(e.newValue) : undefined; } catch (_) {}\n"
        "    var ch = {};\n"
        "    ch[k] = { oldValue: oldVal, newValue: newVal };\n"
        "    notifyChange(ch);\n"
        "  });\n"
        "  var localStore = {\n"
        "    get: function (keys, cb) {\n"
        "      var out = {};\n"
        "      try {\n"
        "        if (keys == null) {\n"
        "          for (var i = 0; i < localStorage.length; i++) {\n"
        "            var sk = localStorage.key(i);\n"
        "            if (sk && sk.indexOf(PREFIX) === 0) {\n"
        "              try { out[sk.slice(PREFIX.length)] = JSON.parse(localStorage.getItem(sk)); } catch (_) {}\n"
        "            }\n"
        "          }\n"
        "        } else if (typeof keys === 'string') {\n"
        "          var v = localStorage.getItem(PREFIX + keys);\n"
        "          if (v !== null) out[keys] = JSON.parse(v);\n"
        "        } else if (Array.isArray(keys)) {\n"
        "          keys.forEach(function (k) {\n"
        "            try { var v = localStorage.getItem(PREFIX + k); if (v !== null) out[k] = JSON.parse(v); } catch (_) {}\n"
        "          });\n"
        "        } else if (typeof keys === 'object') {\n"
        "          Object.keys(keys).forEach(function (k) {\n"
        "            try {\n"
        "              var v = localStorage.getItem(PREFIX + k);\n"
        "              out[k] = v !== null ? JSON.parse(v) : keys[k];\n"
        "            } catch (_) { out[k] = keys[k]; }\n"
        "          });\n"
        "        }\n"
        "      } catch (_) {}\n"
        "      if (typeof cb === 'function') setTimeout(function () { cb(out); }, 0);\n"
        "      return Promise.resolve(out);\n"
        "    },\n"
        "    set: function (obj, cb) {\n"
        "      var ch = {};\n"
        "      Object.keys(obj || {}).forEach(function (k) {\n"
        "        try {\n"
        "          var rawOld = localStorage.getItem(PREFIX + k);\n"
        "          var oldVal = rawOld !== null ? JSON.parse(rawOld) : undefined;\n"
        "          localStorage.setItem(PREFIX + k, JSON.stringify(obj[k]));\n"
        "          ch[k] = { oldValue: oldVal, newValue: obj[k] };\n"
        "        } catch (_) {}\n"
        "      });\n"
        "      if (typeof cb === 'function') setTimeout(cb, 0);\n"
        "      setTimeout(function () { notifyChange(ch); }, 0);\n"
        "      return Promise.resolve();\n"
        "    },\n"
        "    remove: function (keys, cb) {\n"
        "      var ch = {};\n"
        "      (Array.isArray(keys) ? keys : [keys]).forEach(function (k) {\n"
        "        try {\n"
        "          var rawOld = localStorage.getItem(PREFIX + k);\n"
        "          if (rawOld !== null) {\n"
        "            ch[k] = { oldValue: JSON.parse(rawOld), newValue: undefined };\n"
        "            localStorage.removeItem(PREFIX + k);\n"
        "          }\n"
        "        } catch (_) {}\n"
        "      });\n"
        "      if (typeof cb === 'function') setTimeout(cb, 0);\n"
        "      setTimeout(function () { notifyChange(ch); }, 0);\n"
        "      return Promise.resolve();\n"
        "    }\n"
        "  };\n"
        "  function makePort() {\n"
        "    var onMsg = [], onDisc = [], closed = false;\n"
        "    return {\n"
        "      postMessage: function (m) {\n"
        "        if (closed || !m || typeof m.id !== 'number') return;\n"
        "        var delay = Math.max(0, Math.min(Number(m.ms) || 0, 60000));\n"
        "        setTimeout(function () {\n"
        "          if (closed) return;\n"
        "          onMsg.slice().forEach(function (fn) { try { fn({ id: m.id }); } catch (_) {} });\n"
        "        }, delay);\n"
        "      },\n"
        "      onMessage: { addListener: function (fn) { onMsg.push(fn); } },\n"
        "      onDisconnect: { addListener: function (fn) { onDisc.push(fn); } },\n"
        "      disconnect: function () {\n"
        "        if (closed) return; closed = true;\n"
        "        onDisc.slice().forEach(function (fn) { try { fn(); } catch (_) {} });\n"
        "      }\n"
        "    };\n"
        "  }\n"
        "  if (!window.chrome || !window.chrome.runtime || !window.chrome.runtime.id) {\n"
        "    window.chrome = window.chrome || {};\n"
        "    window.chrome.storage = {\n"
        "      local: localStore,\n"
        "      onChanged: {\n"
        "        addListener: function (fn) { if (typeof fn === 'function' && changeListeners.indexOf(fn) < 0) changeListeners.push(fn); },\n"
        "        removeListener: function (fn) { var i = changeListeners.indexOf(fn); if (i >= 0) changeListeners.splice(i, 1); }\n"
        "      }\n"
        "    };\n"
        "    window.chrome.runtime = {\n"
        "      id: 'vhealth-assistant-userscript',\n"
        "      getManifest: function () { return { version: " + json.dumps(version) + " }; },\n"
        "      getURL: function (name) {\n"
        "        window.__miasExecResource(name);\n"
        "        return 'data:text/javascript,';\n"
        "      },\n"
        "      connect: function () { return makePort(); },\n"
        "      sendMessage: function (msg, cb) {\n"
        "        if (msg && msg.type === 'COUNT_UPDATE') window.__miasPendingCount = msg.count;\n"
        "        if (typeof cb === 'function') setTimeout(function () { cb({}); }, 0);\n"
        "      },\n"
        "      onMessage: {\n"
        "        addListener: function (fn) { if (typeof fn === 'function' && msgListeners.indexOf(fn) < 0) msgListeners.push(fn); },\n"
        "        removeListener: function (fn) { var i = msgListeners.indexOf(fn); if (i >= 0) msgListeners.splice(i, 1); }\n"
        "      }\n"
        "    };\n"
        "  }\n"
        "})();\n"
    )


def build_userscript() -> tuple[str, bytes]:
    manifest = json.loads(read_text(EXT_DIR / "manifest.json"))
    version = manifest.get("version", "5.2")
    icon_b64 = base64.b64encode((EXT_DIR / "icons" / "icon48.png").read_bytes()).decode("ascii")

    header_lines = [
        "// ==UserScript==",
        "// @name         vHealth Assistant",
        f"// @namespace    {REPO_PAGE_URL}",
        f"// @version      {version}",
        "// @description  Complete vHealth & MIAS Assistant: geolocation spoof, fast motion, anti-throttling, MIAS lab grading, patient/parameter view, dashboard modal support, group ordering, floating font scaler, and clinical diagnostics tools.",
        "// @author       vHealth Assistant",
        "// @match        https://vhealth.saveetha.com/*",
        "// @match        https://mias.smc.saveetha.com/Faculty/LabTestApprove.aspx*",
        "// @match        https://mias.smc.saveetha.com/Faculty/DynDiagnosis.aspx*",
        "// @match        https://mias.smc.saveetha.com/Faculty/DynDiagnosisSubmit.aspx*",
        f"// @icon         data:image/png;base64,{icon_b64}",
        f"// @updateURL    {RAW_SCRIPT_URL}",
        f"// @downloadURL  {RAW_SCRIPT_URL}",
        "// @run-at       document-start",
        "// @inject-into  page",
        "// @grant        none",
        "// ==/UserScript==",
        "",
    ]

    geo = read_text(SRC_DIR / "geo_spoof.js").rstrip()
    fast = read_text(SRC_DIR / "fast_motion.js").rstrip()
    inject_console = read_text(SRC_DIR / "inject_console.js")
    ai_bridge = read_text(SRC_DIR / "ai_bridge.js")
    vhealth_js = patch_script_injections(read_text(SRC_DIR / "vhealth_autofile.js")).rstrip()
    content_js = patch_script_injections(read_text(SRC_DIR / "content.js")).rstrip()
    shim = build_shim(version, inject_console, ai_bridge)

    script = (
        "\n".join(header_lines)
        + "(function () {\n"
        + "  if (window.__miasUserscriptLoaded) return;\n"
        + "  window.__miasUserscriptLoaded = true;\n\n"
        + "// ---- 1. Geolocation spoof (document-start, MAIN world) ----\n"
        + geo + "\n\n"
        + "// ---- 2. Fast motion (document-start, vHealth only) ----\n"
        + fast + "\n\n"
        + shim + "\n"
        + "// ---- 3. Site Modules (wait until DOM is ready) ----\n"
        + "  function bootModules() {\n"
        + "    if (location.hostname === 'vhealth.saveetha.com') {\n"
        + "      (function () {\n"
        + vhealth_js + "\n"
        + "      })();\n"
        + "    } else if (location.hostname === 'mias.smc.saveetha.com' && "
        + "/\\/Faculty\\/(LabTestApprove|DynDiagnosis|DynDiagnosisSubmit)\\.aspx/i.test(location.pathname)) {\n"
        + "      (function () {\n"
        + content_js + "\n"
        + "      })();\n"
        + "    }\n"
        + "  }\n"
        + "  if (document.readyState === 'loading') {\n"
        + "    document.addEventListener('DOMContentLoaded', bootModules, { once: true });\n"
        + "  } else {\n"
        + "    bootModules();\n"
        + "  }\n"
        + "})();\n"
    )
    raw = script.encode("utf-8")
    for out in OUT_FILES:
        out.write_bytes(raw)
        print(f"Built {out} (v{version}, {len(raw)} bytes)")
    subprocess.run(["node", "--check", str(OUT_FILES[0])], check=True)
    return version, raw


def get_github_token() -> str:
    p = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        text=True,
        capture_output=True,
        check=True,
    )
    for line in p.stdout.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1].strip()
    raise RuntimeError("No GitHub token returned by git credential manager.")


def gh_api(method: str, path: str, token: str, payload: dict | None = None) -> dict:
    url = f"https://api.github.com{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "vhealth-assistant-publisher",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            body = r.read().decode("utf-8")
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"GitHub API {method} {path} failed ({e.code}): {body}") from e


def ensure_repo(token: str) -> dict:
    try:
        return gh_api("GET", f"/repos/{REPO_OWNER}/{REPO_NAME}", token)
    except RuntimeError as e:
        if "(404)" not in str(e):
            raise
    return gh_api(
        "POST",
        "/user/repos",
        token,
        {
            "name": REPO_NAME,
            "description": "vHealth & MIAS Assistant Chrome extension and auto-updating userscript",
            "private": False,
            "auto_init": True,
        },
    )


def collect_repo_files(script_bytes: bytes) -> dict[str, bytes]:
    files: dict[str, bytes] = {
        "vhealth-assistant.user.js": script_bytes,
        "extension/vhealth-assistant.user.js": script_bytes,
        "build_userscript.py": Path(__file__).read_text(encoding="utf-8").replace("\r\n", "\n").encode("utf-8"),
        "README.md": README_MD.encode("utf-8"),
        ".github/workflows/rebuild-userscript.yml": WORKFLOW_YML.encode("utf-8"),
    }
    for rel in SOURCE_JS_FILES:
        files[f"src/{rel}"] = (SRC_DIR / rel).read_text(encoding="utf-8").replace("\r\n", "\n").encode("utf-8")
    for rel in EXT_FILES:
        p = EXT_DIR / rel
        if p.suffix in {".json", ".js", ".html"}:
            files[f"extension/{rel}"] = p.read_text(encoding="utf-8").replace("\r\n", "\n").encode("utf-8")
        else:
            files[f"extension/{rel}"] = p.read_bytes()
    return files


def publish_repo(version: str, script_bytes: bytes) -> None:
    token = get_github_token()
    repo_info = ensure_repo(token)
    default_branch = repo_info.get("default_branch") or REPO_BRANCH
    ref = gh_api("GET", f"/repos/{REPO_OWNER}/{REPO_NAME}/git/ref/heads/{default_branch}", token)
    head_sha = ref["object"]["sha"]
    head_commit = gh_api("GET", f"/repos/{REPO_OWNER}/{REPO_NAME}/git/commits/{head_sha}", token)
    base_tree = head_commit["tree"]["sha"]

    tree_entries = []
    for rel_path, data in collect_repo_files(script_bytes).items():
        blob = gh_api(
            "POST",
            f"/repos/{REPO_OWNER}/{REPO_NAME}/git/blobs",
            token,
            {"content": base64.b64encode(data).decode("ascii"), "encoding": "base64"},
        )
        tree_entries.append({
            "path": rel_path,
            "mode": "100644",
            "type": "blob",
            "sha": blob["sha"],
        })

    new_tree = gh_api(
        "POST",
        f"/repos/{REPO_OWNER}/{REPO_NAME}/git/trees",
        token,
        {"base_tree": base_tree, "tree": tree_entries},
    )
    if new_tree["sha"] == head_commit["tree"]["sha"]:
        print("GitHub repo already up to date.")
        return

    new_commit = gh_api(
        "POST",
        f"/repos/{REPO_OWNER}/{REPO_NAME}/git/commits",
        token,
        {
            "message": f"Update vHealth Assistant v{version}",
            "tree": new_tree["sha"],
            "parents": [head_sha],
        },
    )
    gh_api(
        "PATCH",
        f"/repos/{REPO_OWNER}/{REPO_NAME}/git/refs/heads/{default_branch}",
        token,
        {"sha": new_commit["sha"]},
    )
    print(f"Published commit {new_commit['sha'][:7]} to {REPO_PAGE_URL}")
    print(f"Raw script URL: {RAW_SCRIPT_URL}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--publish", action="store_true", help="Create/update GitHub repository on main")
    args = parser.parse_args()

    version, raw = build_userscript()
    if args.publish:
        publish_repo(version, raw)


if __name__ == "__main__":
    main()
