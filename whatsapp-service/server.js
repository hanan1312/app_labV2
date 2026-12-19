const fs = require('fs');
const path = require('path');

// Minimal zero-dependency .env loader so whatsapp-service stays completely standalone.
(function loadEnvFile() {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    try {
        const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const eqIdx = line.indexOf('=');
            if (eqIdx === -1) continue;
            const key = line.slice(0, eqIdx).trim();
            let val = line.slice(eqIdx + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
            }
            if (key && process.env[key] === undefined) {
                process.env[key] = val;
            }
        }
    } catch (err) {
        console.warn('Warning: failed to load .env file:', err.message);
    }
})();

const express = require('express');
const cors = require('cors');
const { sendMessage, getStatus, logoutClient, reinitializeClient } = require('./whatsapp');

const app = express();

const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const API_KEY = (process.env.WA_API_KEY || '').trim();
const DEFAULT_CENTER_ID = (process.env.WA_DEFAULT_CENTER_ID || 'lab').trim() || 'lab';
const AUTO_INIT = (process.env.WA_AUTO_INIT || 'true').toLowerCase() !== 'false';

app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json());

// Optional API-key protection: enforced only when WA_API_KEY is configured.
const requireApiKey = (req, res, next) => {
    if (!API_KEY) return next();
    const headerKey = (req.headers['x-api-key'] || '').trim();
    const authHeader = (req.headers['authorization'] || '').trim();
    const bearerKey = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    if (headerKey === API_KEY || bearerKey === API_KEY) {
        return next();
    }
    return res.status(401).json({ error: 'Unauthorized: invalid or missing API key' });
};

app.get('/health', (_req, res) => {
    res.json({
        ok: true,
        service: 'whatsapp-service',
        uptime_seconds: Math.floor(process.uptime()),
        default_center_id: DEFAULT_CENTER_ID,
        api_key_protected: Boolean(API_KEY),
    });
});

app.use('/api', requireApiKey);

if (AUTO_INIT) {
    getStatus(DEFAULT_CENTER_ID);
}

app.get('/api/whatsapp/status', (req, res) => {
    const centerId = (req.query.centerId || DEFAULT_CENTER_ID).trim() || DEFAULT_CENTER_ID;
    const status = getStatus(centerId);
    res.json(status);
});

app.post('/api/whatsapp/send', async (req, res) => {
    const centerId = (req.body.centerId || DEFAULT_CENTER_ID).trim() || DEFAULT_CENTER_ID;
    const { phone, message, pdfUrl } = req.body;

    if (!phone || !message) {
        return res.status(400).json({ error: 'Missing required fields (phone, message)' });
    }

    try {
        const success = await sendMessage(centerId, phone, message, pdfUrl);
        if (success) {
            res.status(200).json({ success: true, message: 'WhatsApp message sent!' });
        } else {
            res.status(400).json({ error: 'Number not registered on WhatsApp' });
        }
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/whatsapp/logout', async (req, res) => {
    const centerId = (req.body?.centerId || req.query.centerId || DEFAULT_CENTER_ID).trim() || DEFAULT_CENTER_ID;
    try {
        const result = await logoutClient(centerId);
        res.status(200).json({ success: true, ...result });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/whatsapp/restart', async (req, res) => {
    const centerId = (req.body?.centerId || req.query.centerId || DEFAULT_CENTER_ID).trim() || DEFAULT_CENTER_ID;
    try {
        const result = await reinitializeClient(centerId);
        res.status(200).json({ success: true, ...(result || { status: 'initializing' }) });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/sms/send', async (req, res) => {
    const { phone, message } = req.body;

    if (!phone || !message) {
        return res.status(400).json({ error: 'Missing phone or message payload' });
    }

    try {
        let formattedPhone = String(phone).trim();
        if (formattedPhone.startsWith('01')) formattedPhone = `2${formattedPhone}`;
        else if (!formattedPhone.startsWith('20')) formattedPhone = `20${formattedPhone}`;

        console.log(`[SMS Gateway] Initiating SMS text to: ${formattedPhone}`);
        console.log(`[SMS Message]: ${message}`);

        // Plug your SMS provider API here (e.g., Twilio, Vodafone, Orange, local SMS Gateway)
        res.status(200).json({ success: true, message: 'SMS notification processed successfully!' });
    } catch (error) {
        console.error('SMS Dispatch Failed:', error.message);
        res.status(500).json({ error: error.message });
    }
});

const PORT = parseInt(process.env.NODE_PORT || process.env.PORT || '5050', 10);
const HOST = process.env.HOST || '0.0.0.0';

app.listen(PORT, HOST, () => {
    console.log(`Standalone WhatsApp Service listening on http://${HOST}:${PORT} (centerId=${DEFAULT_CENTER_ID}, apiKey=${API_KEY ? 'enabled' : 'disabled'})`);
});
