// ==UserScript==
// @name         Skycastle Auto Renew
// @namespace    https://panel.skycastle.us/
// @version      1.0.0
// @description  Automatically renews your Skycastle server using your active session cookies in Hermit Lite Apps.
// @match        https://panel.skycastle.us/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // --- Always Active / Always Visible ---
    function keepTabAlwaysActive() {
        try {
            Object.defineProperty(document, 'visibilityState', {
                get: () => 'visible',
                configurable: true,
            });
            Object.defineProperty(document, 'hidden', {
                get: () => false,
                configurable: true,
            });
            document.hasFocus = () => true;

            const blockEvent = (e) => {
                e.stopImmediatePropagation();
            };

            document.addEventListener('visibilitychange', blockEvent, true);
            window.addEventListener('visibilitychange', blockEvent, true);
            window.addEventListener('blur', blockEvent, true);
            document.addEventListener('blur', blockEvent, true);
        } catch (err) {
            console.warn('[Skycastle Auto Renew] Could not override visibility:', err);
        }
    }

    keepTabAlwaysActive();

    // --- Sniff /api/user/billingafk/start ---
    const AFK_START_PATH = '/api/user/billingafk/start';
    const originalFetch = window.fetch.bind(window);

    window.fetch = async function (...args) {
        const response = await originalFetch(...args);
        try {
            const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
            if (reqUrl.includes(AFK_START_PATH)) {
                const cloned = response.clone();
                const data = await cloned.json().catch(() => null);
                const startedAt = data?.data?.session_started_at || Math.floor(Date.now() / 1000);
                const msg = data?.message || (response.ok ? 'AFK session started' : `HTTP ${response.status}`);
                const active = data?.data?.session_active ?? response.ok;

                sendDiscordLog(
                    'Skycastle AFK Session',
                    `${msg}\n**Active:** ${active}\n**Started At:** <t:${startedAt}:F> (<t:${startedAt}:R>)`,
                    !response.ok
                );
            }
        } catch (err) {
            console.warn('[Skycastle Auto Renew] AFK sniff error:', err);
        }
        return response;
    };

    // --- Configuration ---
    const RENEWALS_API = 'https://panel.skycastle.us/api/user/billingresourcesnewservers/renewals';
    const AFK_STATUS_API = 'https://panel.skycastle.us/api/user/billingafk/status';
    const DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/1581238476156960858/flJgo4IK2T4x2QdOofrjKtmj1C74m13J1zOF5dmrkHa0ku4UTu2f6g3I-DLbzUY2r-m4';
    const AFK_WEBHOOK_URL = 'https://discord.com/api/webhooks/1583421386418815018/CbNNbB9geJMp-cOryol0BeBm9_Q5RzCCaQEPeRWrqK18SG4F6oOn-ZoOyuJZi-7WWnbx';
    const RENEW_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24-hour renewal schedule
    const CHECK_INTERVAL_MS = 60 * 60 * 1000; // Check every hour while tab stays open
    const STORAGE_PREFIX = 'skycastle_last_renew_';

    function showToast(message, isError = false) {
        const existing = document.getElementById('skycastle-renew-toast');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.id = 'skycastle-renew-toast';
        toast.textContent = message;
        Object.assign(toast.style, {
            position: 'fixed',
            bottom: '16px',
            right: '16px',
            zIndex: '999999',
            padding: '10px 14px',
            borderRadius: '8px',
            fontSize: '13px',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            color: '#fff',
            backgroundColor: isError ? '#dc2626' : '#16a34a',
            boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
            opacity: '0.95',
            transition: 'opacity 0.3s ease',
            pointerEvents: 'none',
        });

        document.body.appendChild(toast);
        setTimeout(() => {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
        }, 4000);
    }

    function getAccountColor(accountHint = '') {
        const seed = String(accountHint || document.cookie || 'default');
        let hash = 0;
        for (let i = 0; i < seed.length; i++) {
            hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
        }
        // Keep color vibrant and distinct per account
        const r = 64 + (Math.abs(hash) % 160);
        const g = 64 + (Math.abs(hash >> 8) % 160);
        const b = 64 + (Math.abs(hash >> 16) % 160);
        return (r << 16) | (g << 8) | b;
    }

    async function deleteWebhookMessage(webhookUrl, messageId) {
        if (!webhookUrl || !messageId) return;
        try {
            await fetch(`${webhookUrl}/messages/${messageId}`, { method: 'DELETE' });
        } catch (err) {
            console.warn('[Skycastle Auto Renew] Failed to delete webhook message:', err);
        }
    }

    async function sendDiscordLog(title, description, isError = false, webhookUrl = DISCORD_WEBHOOK_URL, options = {}) {
        if (!webhookUrl) return null;
        const { replaceKey = null, autoDeleteMs = 0, accountHint = '' } = options;

        if (replaceKey) {
            const prevId = localStorage.getItem(`skycastle_webhook_msg_${replaceKey}`);
            if (prevId) {
                await deleteWebhookMessage(webhookUrl, prevId);
                localStorage.removeItem(`skycastle_webhook_msg_${replaceKey}`);
            }
        }

        const unixNow = Math.floor(Date.now() / 1000);
        const color = isError ? 0xdc2626 : getAccountColor(accountHint);

        try {
            const res = await fetch(`${webhookUrl}?wait=true`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    embeds: [
                        {
                            title,
                            description: `${description}\n**Time:** <t:${unixNow}:F> (<t:${unixNow}:R>)`,
                            color,
                            timestamp: new Date().toISOString(),
                        },
                    ],
                }),
            });

            if (!res.ok) return null;
            const msg = await res.json().catch(() => null);
            const messageId = msg?.id;

            if (messageId && replaceKey) {
                localStorage.setItem(`skycastle_webhook_msg_${replaceKey}`, messageId);
            }

            if (messageId && autoDeleteMs > 0) {
                setTimeout(() => {
                    deleteWebhookMessage(webhookUrl, messageId);
                    if (replaceKey) {
                        localStorage.removeItem(`skycastle_webhook_msg_${replaceKey}`);
                    }
                }, autoDeleteMs);
            }

            return messageId || null;
        } catch (err) {
            console.warn('[Skycastle Auto Renew] Failed to send Discord webhook:', err);
            return null;
        }
    }

    async function fetchRenewalIds() {
        const response = await fetch(RENEWALS_API, {
            method: 'GET',
            credentials: 'include',
            headers: {
                'Accept': 'application/json',
            },
        });

        if (!response.ok) {
            throw new Error(`Failed to fetch renewals (${response.status})`);
        }

        const payload = await response.json();
        const list =
            payload?.data?.renewals ??
            payload?.renewals ??
            (Array.isArray(payload?.data) ? payload.data : null) ??
            (Array.isArray(payload) ? payload : []);

        return list
            .map((item) => item?.id)
            .filter((id) => id !== undefined && id !== null && id !== '');
    }

    async function renewServerById(serverId, force = false) {
        const now = Date.now();
        const storageKey = `${STORAGE_PREFIX}${serverId}`;
        const lastRenew = parseInt(localStorage.getItem(storageKey) || '0', 10);

        if (!force && now - lastRenew < RENEW_COOLDOWN_MS) {
            const minsLeft = Math.ceil((RENEW_COOLDOWN_MS - (now - lastRenew)) / 60000);
            console.log(`[Skycastle Auto Renew] #${serverId} cooldown active (${minsLeft}m remaining).`);
            return;
        }

        const response = await fetch(`${RENEWALS_API}/${serverId}`, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
            },
            body: '{}',
        });

        if (response.ok) {
            localStorage.setItem(storageKey, String(Date.now()));
            console.log(`[Skycastle Auto Renew] Server #${serverId} renewed successfully.`);
            showToast(`Server #${serverId} renewed`);
            await sendDiscordLog(
                'Skycastle Server Renewed',
                `Server **#${serverId}** was renewed successfully (HTTP ${response.status}).`,
                false
            );
            return { id: serverId, ok: true, status: response.status };
        } else {
            const text = await response.text().catch(() => '');
            console.warn(`[Skycastle Auto Renew] #${serverId} renewal failed (${response.status}):`, text);
            showToast(`Renew #${serverId} failed (${response.status})`, true);
            await sendDiscordLog(
                'Skycastle Renewal Failed',
                `Server **#${serverId}** failed with HTTP **${response.status}**.\n\`\`\`\n${text.slice(0, 500) || 'No response body'}\n\`\`\``,
                true
            );
            return { id: serverId, ok: false, status: response.status, error: text };
        }
    }

    async function renewAllServers(force = true) {
        // Read available client-side cookies (HttpOnly cookies are sent automatically via credentials: 'include')
        const cookies = document.cookie;
        console.log('[Skycastle Auto Renew] Active cookies:', cookies ? 'present' : 'none visible to JS');

        try {
            const ids = await fetchRenewalIds();
            if (ids.length === 0) {
                console.log('[Skycastle Auto Renew] No server renewal IDs found.');
                showToast('No server renewal IDs found', true);
                return;
            }

            for (const id of ids) {
                await renewServerById(id, force);
            }
        } catch (err) {
            console.error('[Skycastle Auto Renew] Error:', err);
            showToast('Renew error (see console)', true);
            await sendDiscordLog(
                'Skycastle Renewal Error',
                `An error occurred while renewing:\n\`\`\`\n${err?.message || String(err)}\n\`\`\``,
                true
            );
        }
    }

    async function sniffAfkStatus() {
        try {
            const response = await fetch(AFK_STATUS_API, {
                method: 'GET',
                credentials: 'include',
                headers: { 'Accept': 'application/json' },
            });

            if (!response.ok) {
                await sendDiscordLog(
                    'Skycastle AFK Status Failed',
                    `Failed to fetch AFK status (HTTP **${response.status}**).`,
                    true,
                    AFK_WEBHOOK_URL
                );
                return;
            }

            const payload = await response.json();
            const d = payload?.data || {};
            const credits = d.user_credits_formatted ?? d.user_credits ?? 'N/A';
            const earnedToday = d.daily_usage?.credits_earned_today ?? 0;
            const maxCredits = d.daily_limits?.max_credits_per_day ?? d.max_credits_per_day ?? 'N/A';
            const sessionsToday = d.daily_usage?.sessions_today ?? 0;
            const maxSessions = d.daily_limits?.max_sessions_per_day ?? d.max_sessions_per_day ?? 'N/A';

            const summary = [
                `**Credits:** ${credits}`,
                `**Session Active:** ${d.session_active ? 'Yes' : 'No'}`,
                `**Minutes AFK:** ${d.minutes_afk ?? 0}`,
                `**Today:** ${earnedToday}/${maxCredits} credits (${sessionsToday}/${maxSessions} sessions)`,
                `**Require Claim:** ${d.require_claim ? 'Yes' : 'No'} | **Captcha:** ${d.require_captcha ? 'Yes' : 'No'}`,
            ].join('\n');

            await sendDiscordLog(
                'Skycastle AFK Status',
                summary,
                false,
                AFK_WEBHOOK_URL,
                {
                    replaceKey: 'afk_status',
                    accountHint: d.user_id ?? d.last_seen_afk ?? '',
                }
            );
        } catch (err) {
            console.warn('[Skycastle Auto Renew] AFK status sniff error:', err);
            await sendDiscordLog(
                'Skycastle AFK Status Error',
                `\`\`\`\n${err?.message || String(err)}\n\`\`\``,
                true,
                AFK_WEBHOOK_URL
            );
        }
    }

    async function clearAfkWebhookMessage() {
        const prevId = localStorage.getItem('skycastle_webhook_msg_afk_status');
        if (prevId) {
            await deleteWebhookMessage(AFK_WEBHOOK_URL, prevId);
            localStorage.removeItem('skycastle_webhook_msg_afk_status');
        }
    }

    function hookAfkLifecycle() {
        const AFK_START_PATH = '/api/user/billingafk/start';
        const AFK_STOP_PATH = '/api/user/billingafk/stop';

        const origFetch = window.fetch;
        window.fetch = async function (...args) {
            const response = await origFetch.apply(this, args);
            try {
                const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
                if (url.includes(AFK_START_PATH)) {
                    sniffAfkStatus();
                } else if (url.includes(AFK_STOP_PATH)) {
                    clearAfkWebhookMessage();
                }
            } catch (_) {}
            return response;
        };

        const origOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, url, ...rest) {
            if (typeof url === 'string') {
                if (url.includes(AFK_START_PATH)) {
                    this.addEventListener('loadend', () => sniffAfkStatus(), { once: true });
                } else if (url.includes(AFK_STOP_PATH)) {
                    this.addEventListener('loadend', () => clearAfkWebhookMessage(), { once: true });
                }
            }
            return origOpen.call(this, method, url, ...rest);
        };
    }

    function addOpenBrowserButton() {
        if (document.getElementById('skycastle-open-browser-btn')) return;

        const btn = document.createElement('button');
        btn.id = 'skycastle-open-browser-btn';
        btn.type = 'button';
        btn.textContent = 'Open in Browser';
        Object.assign(btn.style, {
            position: 'fixed',
            bottom: '16px',
            left: '16px',
            zIndex: '999998',
            padding: '8px 12px',
            borderRadius: '8px',
            border: 'none',
            fontSize: '12px',
            fontWeight: '600',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            color: '#fff',
            backgroundColor: '#2563eb',
            boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
            cursor: 'pointer',
            opacity: '0.9',
        });

        btn.addEventListener('click', () => {
            window.open(window.location.href, '_blank', 'noopener,noreferrer');
        });

        document.body.appendChild(btn);
    }

    addOpenBrowserButton();
    hookAfkLifecycle();

    // Check 24-hour schedule on load, then check hourly while the tab stays open
    renewAllServers(false);
    setInterval(() => {
        renewAllServers(false);
    }, CHECK_INTERVAL_MS);
})();
