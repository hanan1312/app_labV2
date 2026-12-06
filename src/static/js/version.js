// Reads the application license, edition year, and version from /static/skins.json ("license").
// Edit `license.year` and `license.version` in src/static/skins.json — every page updates automatically.
window.APP_LICENSE = {
    owner: 'TalentX-Innovations',
    year: 2026,
    version: '1.0.0',
    get text() {
        return `${this.owner} @${this.year} V ${this.version}`;
    },
};

(function initAppLicense() {
    function renderLicense() {
        const text = window.APP_LICENSE.text;
        document.querySelectorAll('[data-app-license]').forEach((el) => {
            el.textContent = text;
        });
    }

    async function loadLicenseFromSkins() {
        try {
            const res = await fetch(`/static/skins.json?t=${Date.now()}`, { cache: 'no-store' });
            if (res.ok) {
                const skin = await res.json();
                if (skin && skin.license) {
                    if (skin.license.owner != null) window.APP_LICENSE.owner = String(skin.license.owner);
                    if (skin.license.year != null) window.APP_LICENSE.year = skin.license.year;
                    if (skin.license.version != null) window.APP_LICENSE.version = String(skin.license.version);
                }
            }
        } catch (_) {
            // Keep default fallback values if skins.json cannot be reached.
        }
        renderLicense();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', loadLicenseFromSkins);
    } else {
        loadLicenseFromSkins();
    }
})();
