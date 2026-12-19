const qrcode = require('qrcode-terminal');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const fs = require('fs');
const path = require('path');

const clients = new Map();
const centerStatuses = new Map();
const authTimeouts = new Map();
const isCommunicationReady = new Map();

const AUTH_DATA_PATH = process.env.WA_AUTH_DIR || path.join(__dirname, '.wwebjs_auth');
const AUTH_TIMEOUT_MS = parseInt(process.env.WA_AUTH_TIMEOUT_MS || '120000', 10);

const delay = ms => new Promise(res => setTimeout(res, ms));

const resolveChromiumPath = () => {
    if (process.env.PUPPETEER_EXECUTABLE_PATH) {
        return process.env.PUPPETEER_EXECUTABLE_PATH;
    }
    const candidates = [
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
    ];
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate)) return candidate;
        } catch (_) {}
    }
    return '/usr/bin/chromium';
};

const clearAuthTimeout = (centerId) => {
    const existing = authTimeouts.get(centerId);
    if (existing) {
        clearTimeout(existing);
        authTimeouts.delete(centerId);
    }
};

const wipeCenterAuthDir = (centerId) => {
    // Target this center's session folder if present; fall back to wiping AUTH_DATA_PATH.
    const centerDir = path.join(AUTH_DATA_PATH, `session-${centerId}`);
    const target = fs.existsSync(centerDir) ? centerDir : AUTH_DATA_PATH;
    try {
        if (fs.existsSync(target)) {
            fs.rmSync(target, { recursive: true, force: true });
            console.log(`[${centerId}] Deleted session data at ${target}`);
        }
    } catch (err) {
        console.error(`[${centerId}] Error deleting session folder:`, err);
    }
};

// Self-healing handler for unexpected disconnects / auth failures.
const wipeSessionAndRestart = (centerId) => {
    console.log(`[${centerId}] Wiping expired session data...`);
    clearAuthTimeout(centerId);
    wipeCenterAuthDir(centerId);

    if (process.env.WA_EXIT_ON_DISCONNECT === 'true') {
        console.log(`[${centerId}] Exiting process so process manager restarts the service...`);
        process.exit(1);
    }

    centerStatuses.set(centerId, { status: 'offline', message: 'Session cleared. Ready to re-pair.' });
    setTimeout(() => initializeClient(centerId), 1500);
};

const initializeClient = (centerId) => {
    if (clients.has(centerId)) return;

    clearAuthTimeout(centerId);
    isCommunicationReady.delete(centerId);
    centerStatuses.set(centerId, { status: 'initializing', message: 'Starting WhatsApp...' });
    console.log(`[${centerId}] Starting New WhatsApp Session...`);

    const client = new Client({
        authStrategy: new LocalAuth({
            clientId: centerId,
            dataPath: AUTH_DATA_PATH,
        }),
        puppeteer: {
            executablePath: resolveChromiumPath(),
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--no-first-run',
                '--no-zygote',
                '--single-process',
                '--disable-gpu',
                '--disable-extensions',
                '--disable-background-networking',
                '--disable-default-apps',
                '--disable-sync',
                '--disable-translate',
                '--hide-scrollbars',
                '--metrics-recording-only',
                '--mute-audio',
                '--no-default-browser-check',
                '--safebrowsing-disable-auto-update',
            ],
        },
    });

    client.on('qr', (qr) => {
        console.log(`[${centerId}] A New QR code is generated.`);
        qrcode.generate(qr, { small: true });
        centerStatuses.set(centerId, {
            status: 'qr',
            qrCode: qr,
            message: 'Waiting for Scanning The QR Code ...',
        });

        if (!authTimeouts.has(centerId)) {
            const timeout = setTimeout(() => {
                console.log(`[${centerId}] QR scan timeout reached — closing idle session to save memory.`);
                centerStatuses.set(centerId, {
                    status: 'offline',
                    message: 'Session Expired, Please Refresh to Generate a New QR Code...',
                });
                client.destroy().catch(() => {});
                clients.delete(centerId);
                authTimeouts.delete(centerId);
            }, AUTH_TIMEOUT_MS);
            authTimeouts.set(centerId, timeout);
        }
    });

    client.on('ready', () => {
        clearAuthTimeout(centerId);
        console.log(`[${centerId}] WhatsApp connected successfully!`);
        centerStatuses.set(centerId, {
            status: 'connected',
            message: 'Connected and ready for automatic messaging',
        });

        setTimeout(() => {
            if (clients.get(centerId) === client) {
                isCommunicationReady.set(centerId, true);
                centerStatuses.set(centerId, { status: 'connected', message: 'Ready' });
            }
        }, 5000);
    });

    client.on('disconnected', (reason) => {
        console.log(`[${centerId}] Disconnected: ${reason}`);
        clearAuthTimeout(centerId);
        centerStatuses.set(centerId, { status: 'offline', message: 'Phone Disconnected' });
        clients.delete(centerId);
        client.destroy()
            .then(() => wipeSessionAndRestart(centerId))
            .catch(() => wipeSessionAndRestart(centerId));
    });

    client.on('auth_failure', (msg) => {
        console.error(`[${centerId}] Pairing failure:`, msg);
        clearAuthTimeout(centerId);
        centerStatuses.set(centerId, { status: 'offline', message: 'Failed To Connect, Please Try Again' });
        clients.delete(centerId);
        client.destroy()
            .then(() => wipeSessionAndRestart(centerId))
            .catch(() => wipeSessionAndRestart(centerId));
    });

    client.initialize().catch((err) => {
        console.error(`[${centerId}] ERR: Connection initialization failed:`, err);
        clearAuthTimeout(centerId);
        centerStatuses.set(centerId, { status: 'error', message: `Error opening browser: ${err.message || err}` });
        clients.delete(centerId);
        client.destroy().catch(() => {});
    });

    clients.set(centerId, client);
};

const getStatus = (centerId) => {
    if (!clients.has(centerId)) {
        initializeClient(centerId);
        return centerStatuses.get(centerId) || { status: 'initializing', message: 'Starting WhatsApp...' };
    }
    return centerStatuses.get(centerId) || { status: 'offline', message: 'Offline' };
};

const logoutClient = async (centerId) => {
    clearAuthTimeout(centerId);
    const client = clients.get(centerId);
    clients.delete(centerId);
    isCommunicationReady.delete(centerId);

    if (client) {
        try {
            await client.logout();
        } catch (_) {
            // Session may already be disconnected — proceed to destroy.
        }
        try {
            await client.destroy();
        } catch (e) {
            console.log(`[${centerId}] Error during destroy:`, e.message);
        }
    }

    wipeCenterAuthDir(centerId);
    centerStatuses.set(centerId, { status: 'offline', message: 'Logged out successfully' });
    console.log(`[${centerId}] Logged out and cleared session.`);

    // Re-initialize so a fresh QR code becomes available right away.
    setTimeout(() => initializeClient(centerId), 1000);
    return { status: 'offline', message: 'Logged out. Generating a new QR code...' };
};

const isRecoverableBrowserError = (error) => {
    const msg = (error && error.message) || '';
    return /detached Frame|Session closed|Target closed|Execution context was destroyed|Protocol error/i.test(msg);
};

const reinitializeClient = async (centerId) => {
    console.log(`[${centerId}] Reinitializing browser session...`);
    clearAuthTimeout(centerId);
    const client = clients.get(centerId);
    clients.delete(centerId);
    isCommunicationReady.delete(centerId);
    centerStatuses.set(centerId, { status: 'initializing', message: 'Reinitializing connection...' });

    if (client) {
        try {
            await client.destroy();
        } catch (_) {
            // Already broken — nothing to clean up.
        }
    }

    initializeClient(centerId);
    return centerStatuses.get(centerId);
};

const sendMessage = async (centerId, phone, message, pdfUrl = null) => {
    const client = clients.get(centerId);
    if (!client) throw new Error('WhatsApp client is not initialized for this center yet');

    const status = centerStatuses.get(centerId);
    if (status && status.status !== 'connected') {
        throw new Error('WhatsApp is not connected. Please scan the QR code first.');
    }

    try {
        let formattedPhone = String(phone).trim().replace(/[^\d+]/g, '');
        if (formattedPhone.startsWith('+')) formattedPhone = formattedPhone.slice(1);
        if (formattedPhone.startsWith('01')) formattedPhone = `2${formattedPhone}`;
        else if (!formattedPhone.startsWith('20') && formattedPhone.length <= 10) formattedPhone = `20${formattedPhone}`;

        const chatId = `${formattedPhone}@c.us`;

        const isRegistered = await client.isRegisteredUser(chatId);
        if (!isRegistered) {
            console.log(`[${centerId}] The number ${formattedPhone} is not registered on WhatsApp.`);
            return false;
        }

        try {
            const chat = await client.getChatById(chatId);
            if (chat) {
                await chat.sendStateTyping();
                await delay(Math.floor(Math.random() * 2000) + 1500);
            }
        } catch (_) {
            console.log(`[${centerId}] No prior chat history, skipping typing indicator.`);
        }

        if (pdfUrl) {
            try {
                const media = await MessageMedia.fromUrl(pdfUrl);
                await client.sendMessage(chatId, media, { caption: message });
                console.log(`[${centerId}] PDF & Message sent to: ${formattedPhone}`);
            } catch (mediaError) {
                console.error(`[${centerId}] Failed to download PDF:`, mediaError);
                await client.sendMessage(chatId, `${message}\n\nLink: ${pdfUrl}`);
            }
        } else {
            await client.sendMessage(chatId, message);
            console.log(`[${centerId}] Text sent to: ${formattedPhone}`);
        }

        try {
            const chat = await client.getChatById(chatId);
            if (chat) await chat.clearState();
        } catch (_) {}

        return true;
    } catch (error) {
        console.error(`[${centerId}] Failed to send to ${phone}:`, error.message);
        if (isRecoverableBrowserError(error)) {
            reinitializeClient(centerId).catch(err =>
                console.error(`[${centerId}] Failed to reinitialize after browser error:`, err.message));
        }
        throw error;
    }
};

module.exports = { getStatus, logoutClient, reinitializeClient, sendMessage };
