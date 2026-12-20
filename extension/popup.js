document.addEventListener('DOMContentLoaded', () => {
    const URL_BASE = 'https://vhealth.saveetha.com/approvals?type=lab-results';
    const verBadge = document.getElementById('script-ver');
    const statusPill = document.getElementById('status-pill');
    const errorBox = document.getElementById('error-box');
    const metaInfo = document.getElementById('meta-info');
    const syncBtn = document.getElementById('sync-btn');
    const settingsBtn = document.getElementById('ext-settings-btn');
    const openApprovalsBtn = document.getElementById('open-approvals-btn');
    const repoLink = document.getElementById('repo-link');

    function fmtTime(ts) {
        if (!ts) return 'never';
        try {
            return new Date(ts).toLocaleString([], {
                month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
            });
        } catch (_) {
            return 'just now';
        }
    }

    function render(state) {
        if (!state) return;
        const ver = state.version ? 'v' + String(state.version).replace(/^v/i, '') : 'v5.2';
        verBadge.textContent = ver;

        if (state.repoPageUrl && repoLink) {
            repoLink.href = state.repoPageUrl;
        }

        if (!state.apiReady) {
            statusPill.textContent = 'Permission needed';
            statusPill.className = 'pill warn';
            errorBox.textContent = state.error || 'Enable "Allow User Scripts" on the extension Details page (or Developer Mode on older Chrome).';
            errorBox.classList.add('show');
            settingsBtn.style.display = 'flex';
            metaInfo.innerHTML = 'Script injection is waiting for Chrome User Scripts permission.';
            return;
        }

        settingsBtn.style.display = 'none';
        if (state.error) {
            statusPill.textContent = 'Cached (' + (state.source || 'local') + ')';
            statusPill.className = 'pill sync';
            errorBox.textContent = 'Last sync note: ' + state.error;
            errorBox.classList.add('show');
        } else {
            const isRemote = state.source === 'github' || state.source === 'gist';
            statusPill.textContent = isRemote ? 'Active (GitHub)' : 'Active (Local)';
            statusPill.className = 'pill ok';
            errorBox.classList.remove('show');
        }

        const isRemote = state.source === 'github' || state.source === 'gist';
        const srcLabel = isRemote ? 'GitHub Repo (remote)' : 'Packaged fallback';
        metaInfo.innerHTML =
            'Source: <strong>' + srcLabel + '</strong><br>' +
            'Last checked: <strong>' + fmtTime(state.checkedAt) + '</strong><br>' +
            'Last updated: <strong>' + fmtTime(state.updatedAt) + '</strong>';
    }

    if (openApprovalsBtn) {
        openApprovalsBtn.onclick = () => {
            chrome.tabs.create({ url: URL_BASE });
        };
    }

    if (settingsBtn) {
        settingsBtn.onclick = () => {
            chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
        };
    }

    if (syncBtn) {
        syncBtn.onclick = () => {
            syncBtn.disabled = true;
            syncBtn.textContent = '⏳ Syncing from GitHub…';
            statusPill.textContent = 'Syncing…';
            statusPill.className = 'pill sync';
            chrome.runtime.sendMessage({ type: 'SYNC_NOW' }, (res) => {
                syncBtn.disabled = false;
                syncBtn.textContent = '🔄 Check & Update from GitHub';
                if (chrome.runtime.lastError) {
                    render({ apiReady: false, error: chrome.runtime.lastError.message });
                    return;
                }
                render(res);
            });
        };
    }

    chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (res) => {
        if (chrome.runtime.lastError) {
            render({ apiReady: false, error: chrome.runtime.lastError.message });
            return;
        }
        render(res);
    });
});
