const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

let compareSemver;
let selectAssetForPlatform;
let UpdateService;

describe('update-service.ts — semver comparison & cross-OS asset selection', () => {
    const origLoad = Module._load;

    before(() => {
        Module._load = function (req, parent, isMain) {
            if (req === 'electron') {
                return {
                    app: { isPackaged: false, getVersion: () => '1.0.0' },
                    BrowserWindow: { getAllWindows: () => [] },
                    Notification: { isSupported: () => false },
                    shell: { openExternal() {} }
                };
            }
            return origLoad.apply(this, arguments);
        };
        ({ compareSemver, selectAssetForPlatform, UpdateService } = require('../../dist/main/services/update-service'));
    });

    after(() => {
        Module._load = origLoad;
    });

    describe('compareSemver', () => {
        it('correctly compares major, minor, patch, and leading v prefixes', () => {
            assert.equal(compareSemver('1.0.1', '1.0.0'), 1);
            assert.equal(compareSemver('v1.2.0', '1.1.9'), 1);
            assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
            assert.equal(compareSemver('v1.0.0', '1.0.0'), 0);
            assert.equal(compareSemver('1.0.0', '1.0.1'), -1);
            assert.equal(compareSemver('1.1.0', 'v1.2.0'), -1);
        });
    });

    describe('selectAssetForPlatform', () => {
        const assets = [
            { name: 'Environment-Variables-Manager-Setup-1.1.0.exe', browser_download_url: 'https://dl/win-setup.exe' },
            { name: 'Environment-Variables-Manager-1.1.0-mac-arm64.dmg', browser_download_url: 'https://dl/mac-arm64.dmg' },
            { name: 'Environment-Variables-Manager-1.1.0-mac-x64.dmg', browser_download_url: 'https://dl/mac-x64.dmg' },
            { name: 'Environment-Variables-Manager-1.1.0-linux-x64.AppImage', browser_download_url: 'https://dl/linux.AppImage' },
            { name: 'Environment-Variables-Manager-1.1.0-linux-x64.deb', browser_download_url: 'https://dl/linux.deb' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://dl/sums.txt' }
        ];

        it('selects NSIS setup exe on Windows', () => {
            assert.equal(selectAssetForPlatform(assets, 'win32', 'x64', false), 'https://dl/win-setup.exe');
        });

        it('selects matching arch DMG on macOS (arm64 vs x64)', () => {
            assert.equal(selectAssetForPlatform(assets, 'darwin', 'arm64', false), 'https://dl/mac-arm64.dmg');
            assert.equal(selectAssetForPlatform(assets, 'darwin', 'x64', false), 'https://dl/mac-x64.dmg');
        });

        it('selects AppImage when running as AppImage and .deb otherwise on Linux', () => {
            assert.equal(selectAssetForPlatform(assets, 'linux', 'x64', true), 'https://dl/linux.AppImage');
            assert.equal(selectAssetForPlatform(assets, 'linux', 'x64', false), 'https://dl/linux.deb');
        });
    });

    describe('UpdateService.checkForUpdates (test mode)', () => {
        it('returns not-available and caches lastStatus with checkedAt timestamp', async () => {
            const prev = process.env.ENV_VARS_TEST_MODE;
            process.env.ENV_VARS_TEST_MODE = '1';
            try {
                const res = await UpdateService.checkForUpdates(false);
                assert.equal(res.success, true);
                assert.equal(res.status, 'not-available');
                const cached = UpdateService.getLastStatus();
                assert.ok(cached);
                assert.equal(cached.status, 'not-available');
                assert.equal(cached.currentVersion, '1.0.0');
                assert.ok(cached.checkedAt && !Number.isNaN(Date.parse(cached.checkedAt)));
            } finally {
                if (prev === undefined) delete process.env.ENV_VARS_TEST_MODE;
                else process.env.ENV_VARS_TEST_MODE = prev;
            }
        });
    });
});
