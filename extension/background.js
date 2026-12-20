/**
 * vHealth Assistant — Dynamic GitHub UserScript Injector (Manifest V3)
 * Fetches the latest vhealth-assistant.user.js from GitHub, caches it in
 * chrome.storage.local, and registers/updates it in MAIN world via chrome.userScripts.
 */

const SCRIPT_ID = 'vhealth-assistant-main';
const DEFAULT_SCRIPT_URL = 'https://raw.githubusercontent.com/gunak1810/vhealth-assistant/main/vhealth-assistant.user.js';
const REPO_PAGE_URL = 'https://github.com/gunak1810/vhealth-assistant';
const SYNC_ALARM = 'mias-sync-remote-script';
const SYNC_MINUTES = 15;

const TARGET_MATCHES = [
    'https://vhealth.saveetha.com/*',
    'https://mias.smc.saveetha.com/Faculty/LabTestApprove.aspx*',
    'https://mias.smc.saveetha.com/Faculty/DynDiagnosis.aspx*',
    'https://mias.smc.saveetha.com/Faculty/DynDiagnosisSubmit.aspx*'
];

const STORAGE_KEYS = {
    url: 'mias_script_url',
    code: 'mias_gist_code',
    version: 'mias_gist_version',
    hash: 'mias_gist_hash',
    source: 'mias_gist_source',
    checkedAt: 'mias_gist_checked_at',
    updatedAt: 'mias_gist_updated_at',
    error: 'mias_gist_error',
    apiReady: 'mias_user_scripts_ready'
};

let inflightSync = null;

function parseScriptVersion(code) {
    const m = String(code || '').match(/^\s*\/\/\s*@version\s+([^\r\n]+)/m);
    return m ? m[1].trim() : '';
}

function fastHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16) + ':' + str.length;
}

function isValidUserscript(code) {
    return typeof code === 'string'
        && code.length > 50000
        && code.includes('// ==UserScript==')
        && code.includes('window.__miasUserscriptLoaded');
}

async function setBadge(ok, msg) {
    try {
        await chrome.action.setBadgeText({ text: ok ? '' : '!' });
        if (!ok) {
            await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
        }
        await chrome.action.setTitle({
            title: ok ? 'vHealth Assistant (Active)' : ('vHealth Assistant — ' + (msg || 'Action required'))
        });
    } catch (_) { }
}

async function isUserScriptsEnabled() {
    try {
        if (!chrome.userScripts || typeof chrome.userScripts.getScripts !== 'function') {
            return { ok: false, reason: 'Enable "Allow User Scripts" on the extension Details page (or Developer Mode on older Chrome).' };
        }
        await chrome.userScripts.getScripts();
        return { ok: true, reason: '' };
    } catch (err) {
        return {
            ok: false,
            reason: 'Enable "Allow User Scripts" in chrome://extensions Details (' + (err && err.message ? err.message : 'API disabled') + ')'
        };
    }
}

async function registerScriptSpec(codeOrNull) {
    const spec = {
        id: SCRIPT_ID,
        matches: TARGET_MATCHES,
        allFrames: true,
        runAt: 'document_start',
        world: 'MAIN',
        js: [codeOrNull ? { code: codeOrNull } : { file: 'vhealth-assistant.user.js' }]
    };
    const existing = await chrome.userScripts.getScripts({ ids: [SCRIPT_ID] });
    if (existing && existing.length) {
        await chrome.userScripts.update([spec]);
    } else {
        await chrome.userScripts.register([spec]);
    }
}

async function fetchRemoteScript(url) {
    const sep = url.includes('?') ? '&' : '?';
    const bustUrl = url + sep + '_t=' + Date.now();
    const res = await fetch(bustUrl, { cache: 'no-store' });
    if (!res.ok) {
        throw new Error('HTTP ' + res.status + ' while fetching script from GitHub');
    }
    const text = await res.text();
    if (!isValidUserscript(text)) {
        throw new Error('Fetched content does not look like a valid vHealth Assistant userscript');
    }
    return text;
}

async function syncAndRegister(forceRemote = true) {
    if (inflightSync) return inflightSync;
    inflightSync = (async () => {
        const stored = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
        const scriptUrl = stored[STORAGE_KEYS.url] || DEFAULT_SCRIPT_URL;
        let cachedCode = stored[STORAGE_KEYS.code] || '';
        let cachedHash = stored[STORAGE_KEYS.hash] || '';
        let version = stored[STORAGE_KEYS.version] || '';
        let source = stored[STORAGE_KEYS.source] || (cachedCode ? 'github' : 'local');
        let errorMsg = '';

        const api = await isUserScriptsEnabled();
        if (!api.ok) {
            await chrome.storage.local.set({
                [STORAGE_KEYS.apiReady]: false,
                [STORAGE_KEYS.error]: api.reason
            });
            await setBadge(false, api.reason);
            return { ok: false, apiReady: false, error: api.reason };
        }

        // Ensure script is registered right away using cache or packaged fallback file
        try {
            const existing = await chrome.userScripts.getScripts({ ids: [SCRIPT_ID] });
            if (!existing || !existing.length) {
                await registerScriptSpec(cachedCode || null);
                if (!cachedCode) {
                    const localUrl = chrome.runtime.getURL('vhealth-assistant.user.js');
                    try {
                        const localTxt = await (await fetch(localUrl)).text();
                        version = parseScriptVersion(localTxt) || chrome.runtime.getManifest().version;
                    } catch (_) {
                        version = chrome.runtime.getManifest().version;
                    }
                    source = 'local';
                }
            }
        } catch (err) {
            errorMsg = 'Registration failed: ' + (err && err.message ? err.message : String(err));
        }

        const now = Date.now();
        let updatedAt = stored[STORAGE_KEYS.updatedAt] || 0;

        if (forceRemote) {
            try {
                const remoteCode = await fetchRemoteScript(scriptUrl);
                const remoteHash = fastHash(remoteCode);
                const remoteVersion = parseScriptVersion(remoteCode) || chrome.runtime.getManifest().version;
                if (remoteHash !== cachedHash) {
                    await registerScriptSpec(remoteCode);
                    cachedCode = remoteCode;
                    cachedHash = remoteHash;
                    version = remoteVersion;
                    source = 'github';
                    updatedAt = now;
                } else {
                    version = remoteVersion;
                    source = 'github';
                }
                errorMsg = '';
            } catch (err) {
                errorMsg = (err && err.message) ? err.message : String(err);
            }
        }

        const saveObj = {
            [STORAGE_KEYS.apiReady]: true,
            [STORAGE_KEYS.url]: scriptUrl,
            [STORAGE_KEYS.version]: version || chrome.runtime.getManifest().version,
            [STORAGE_KEYS.source]: source,
            [STORAGE_KEYS.checkedAt]: now,
            [STORAGE_KEYS.updatedAt]: updatedAt || now,
            [STORAGE_KEYS.error]: errorMsg
        };
        if (cachedCode) {
            saveObj[STORAGE_KEYS.code] = cachedCode;
            saveObj[STORAGE_KEYS.hash] = cachedHash;
        }
        try {
            await chrome.storage.local.set(saveObj);
        } catch (_) {
            // Ignore storage quota errors cleanly; active registration stays intact
        }

        await setBadge(true);
        return {
            ok: true,
            apiReady: true,
            version: saveObj[STORAGE_KEYS.version],
            source: saveObj[STORAGE_KEYS.source],
            checkedAt: saveObj[STORAGE_KEYS.checkedAt],
            updatedAt: saveObj[STORAGE_KEYS.updatedAt],
            error: errorMsg
        };
    })().finally(() => {
        inflightSync = null;
    });
    return inflightSync;
}

async function ensureAlarm() {
    try {
        const existing = await chrome.alarms.get(SYNC_ALARM);
        if (!existing) {
            chrome.alarms.create(SYNC_ALARM, { periodInMinutes: SYNC_MINUTES });
        }
    } catch (_) { }
}

chrome.runtime.onInstalled.addListener(() => {
    ensureAlarm();
    syncAndRegister(true);
});

chrome.runtime.onStartup.addListener(() => {
    ensureAlarm();
    syncAndRegister(true);
});

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === SYNC_ALARM) {
        syncAndRegister(true);
    }
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'loading') {
        chrome.storage.local.get([STORAGE_KEYS.apiReady], (res) => {
            if (!res || !res[STORAGE_KEYS.apiReady]) {
                syncAndRegister(true);
            }
        });
    }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request || !request.type) return false;
    if (request.type === 'GET_STATUS') {
        chrome.storage.local.get(Object.values(STORAGE_KEYS), async (stored) => {
            const api = await isUserScriptsEnabled();
            if (api.ok && !stored[STORAGE_KEYS.apiReady]) {
                const synced = await syncAndRegister(true);
                sendResponse(Object.assign({ repoPageUrl: REPO_PAGE_URL }, synced));
                return;
            }
            sendResponse({
                ok: api.ok,
                apiReady: api.ok,
                url: stored[STORAGE_KEYS.url] || DEFAULT_SCRIPT_URL,
                repoPageUrl: REPO_PAGE_URL,
                version: stored[STORAGE_KEYS.version] || chrome.runtime.getManifest().version,
                source: stored[STORAGE_KEYS.source] || 'local',
                checkedAt: stored[STORAGE_KEYS.checkedAt] || 0,
                updatedAt: stored[STORAGE_KEYS.updatedAt] || 0,
                error: api.ok ? (stored[STORAGE_KEYS.error] || '') : api.reason
            });
        });
        return true;
    }
    if (request.type === 'SYNC_NOW') {
        syncAndRegister(true).then((res) => {
            sendResponse(Object.assign({ repoPageUrl: REPO_PAGE_URL }, res));
        }).catch((err) => {
            sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
        });
        return true;
    }
    return false;
});
