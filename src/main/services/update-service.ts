import { app, BrowserWindow, Notification, shell } from 'electron';
import * as https from 'https';

export interface UpdateStatusPayload {
    status: 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
    currentVersion: string;
    latestVersion?: string;
    releaseNotes?: string;
    downloadUrl?: string;
    canAutoInstall?: boolean;
    percent?: number;
    message?: string;
    checkedAt?: string;
}

export interface GitHubReleaseAsset {
    name: string;
    browser_download_url: string;
}

export interface GitHubReleaseInfo {
    tag_name?: string;
    html_url?: string;
    body?: string;
    assets?: GitHubReleaseAsset[];
}

const GITHUB_OWNER = 'devremoto';
const GITHUB_REPO = 'env-vars-manager';
const CHECK_INTERVAL_MS = 30 * 60 * 1000; // Check automatically every 30 minutes
const STARTUP_DELAY_MS = 5000;

/**
 * Compares two semver strings (e.g. "v1.2.3" vs "1.2.0").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
    const parse = (v: string) =>
        String(v || '0.0.0')
            .trim()
            .replace(/^v/i, '')
            .split('-')[0]
            .split('.')
            .map(n => parseInt(n, 10) || 0);

    const pa = parse(a);
    const pb = parse(b);
    const len = Math.max(pa.length, pb.length, 3);

    for (let i = 0; i < len; i++) {
        const na = pa[i] || 0;
        const nb = pb[i] || 0;
        if (na > nb) return 1;
        if (na < nb) return -1;
    }
    return 0;
}

/**
 * Picks the best matching installer asset URL for the current OS and architecture.
 */
export function selectAssetForPlatform(
    assets: GitHubReleaseAsset[] = [],
    platform: string = process.platform,
    arch: string = process.arch,
    isAppImage: boolean = Boolean(process.env.APPIMAGE)
): string | undefined {
    const lower = assets.map(a => ({ ...a, lname: (a.name || '').toLowerCase() }));

    if (platform === 'win32') {
        const match = lower.find(a => a.lname.endsWith('.exe') && a.lname.includes('setup') && !a.lname.includes('uninstaller'))
            || lower.find(a => a.lname.endsWith('.exe') && !a.lname.includes('uninstaller'));
        return match?.browser_download_url;
    }

    if (platform === 'darwin') {
        const archTag = arch === 'arm64' ? 'arm64' : 'x64';
        const match = lower.find(a => a.lname.endsWith('.dmg') && a.lname.includes(archTag))
            || lower.find(a => a.lname.endsWith('.dmg'))
            || lower.find(a => a.lname.endsWith('.zip') && a.lname.includes(archTag));
        return match?.browser_download_url;
    }

    if (platform === 'linux') {
        if (isAppImage) {
            const appImg = lower.find(a => a.lname.endsWith('.appimage'));
            if (appImg) return appImg.browser_download_url;
        }
        const deb = lower.find(a => a.lname.endsWith('.deb'))
            || lower.find(a => a.lname.endsWith('.appimage'));
        return deb?.browser_download_url;
    }

    return undefined;
}

function fetchLatestGitHubRelease(): Promise<GitHubReleaseInfo | null> {
    return new Promise((resolve, reject) => {
        const req = https.get(
            {
                hostname: 'api.github.com',
                path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
                headers: {
                    'User-Agent': `${GITHUB_REPO}/${app?.getVersion?.() || '1.0.0'}`,
                    'Accept': 'application/vnd.github+json'
                },
                timeout: 10000
            },
            (res) => {
                let body = '';
                res.on('data', chunk => { body += chunk; });
                res.on('end', () => {
                    if (res.statusCode === 404) {
                        resolve(null);
                        return;
                    }
                    if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                        try {
                            resolve(JSON.parse(body));
                        } catch (err) {
                            reject(err);
                        }
                    } else {
                        reject(new Error(`GitHub Releases API returned HTTP ${res.statusCode}`));
                    }
                });
            }
        );
        req.on('error', reject);
        req.on('timeout', () => {
            req.destroy(new Error('GitHub Releases API request timed out'));
        });
    });
}

export class UpdateService {
    private static initialized = false;
    private static getMainWindow: () => BrowserWindow | null = () => null;
    private static autoUpdater: any = null;
    private static checkTimer: NodeJS.Timeout | null = null;
    private static lastNotifiedVersion: string | null = null;
    private static lastStatus: UpdateStatusPayload | null = null;
    private static manualFallbackUrl: string | null = null;
    private static isSilentCheck = true;

    /**
     * Windows NSIS and Linux AppImage support seamless unsigned in-place auto-update.
     * Unsigned macOS (.dmg) and Linux (.deb) fall back cleanly to direct installer download.
     */
    static supportsInPlaceAutoUpdate(): boolean {
        if (!app.isPackaged) return false;
        if (process.platform === 'win32') return true;
        if (process.platform === 'linux' && Boolean(process.env.APPIMAGE)) return true;
        return false;
    }

    static initialize(getMainWindow: () => BrowserWindow | null) {
        this.getMainWindow = getMainWindow;
        if (this.initialized) return;
        this.initialized = true;

        if (process.env.ENV_VARS_TEST_MODE === '1' || process.env.ENV_VARS_HEADLESS === '1') {
            return;
        }

        if (this.supportsInPlaceAutoUpdate()) {
            try {
                const { autoUpdater } = require('electron-updater');
                this.autoUpdater = autoUpdater;
                autoUpdater.autoDownload = false;
                autoUpdater.autoInstallOnAppQuit = true;

                autoUpdater.on('checking-for-update', () => {
                    this.emitStatus({
                        status: 'checking',
                        currentVersion: app.getVersion()
                    });
                });

                autoUpdater.on('update-available', (info: any) => {
                    const latestVersion = String(info?.version || '').replace(/^v/i, '');
                    this.notifyNewVersion(latestVersion);
                    this.emitStatus({
                        status: 'available',
                        currentVersion: app.getVersion(),
                        latestVersion,
                        canAutoInstall: true,
                        downloadUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tag/v${latestVersion}`,
                        message: `Version v${latestVersion} is available.`
                    });
                });

                autoUpdater.on('update-not-available', () => {
                    this.emitStatus({
                        status: 'not-available',
                        currentVersion: app.getVersion(),
                        message: 'You are on the latest version.'
                    });
                });

                autoUpdater.on('download-progress', (progress: any) => {
                    this.emitStatus({
                        status: 'downloading',
                        currentVersion: app.getVersion(),
                        latestVersion: this.lastStatus?.latestVersion,
                        canAutoInstall: true,
                        percent: Math.round(progress?.percent || 0),
                        message: `Downloading update (${Math.round(progress?.percent || 0)}%)...`
                    });
                });

                autoUpdater.on('update-downloaded', (info: any) => {
                    const latestVersion = String(info?.version || this.lastStatus?.latestVersion || '').replace(/^v/i, '');
                    this.emitStatus({
                        status: 'downloaded',
                        currentVersion: app.getVersion(),
                        latestVersion,
                        canAutoInstall: true,
                        percent: 100,
                        message: `Version v${latestVersion} is ready to install.`
                    });
                });

                autoUpdater.on('error', (err: any) => {
                    // Fall back to GitHub Releases API check if electron-updater hits a metadata/signature error
                    console.warn('[UpdateService] electron-updater error, falling back to GitHub Releases check:', err?.message);
                    this.checkViaGitHubApi(this.isSilentCheck).catch((fallbackErr: any) => {
                        if (!this.isSilentCheck) {
                            this.emitStatus({
                                status: 'error',
                                currentVersion: app.getVersion(),
                                message: fallbackErr?.message || err?.message || 'Update check failed'
                            });
                        }
                    });
                });
            } catch (err: any) {
                console.warn('[UpdateService] electron-updater unavailable, using GitHub Releases check:', err?.message);
                this.autoUpdater = null;
            }
        }

        // Automatically check shortly after startup and periodically while running
        if (app.isPackaged) {
            setTimeout(() => {
                this.checkForUpdates(true).catch(() => { /* silent background check */ });
            }, STARTUP_DELAY_MS);

            this.checkTimer = setInterval(() => {
                this.checkForUpdates(true).catch(() => { /* silent periodic check */ });
            }, CHECK_INTERVAL_MS);
            this.checkTimer.unref?.();
        }
    }

    static getLastStatus(): UpdateStatusPayload | null {
        return this.lastStatus;
    }

    static async checkForUpdates(silent = false): Promise<{ success: boolean; status?: string; latestVersion?: string; currentVersion?: string; message?: string; error?: string }> {
        this.isSilentCheck = silent;
        const currentVersion = app.getVersion();

        if (process.env.ENV_VARS_TEST_MODE === '1') {
            const payload: UpdateStatusPayload = {
                status: 'not-available',
                currentVersion,
                message: 'You are on the latest version.',
                checkedAt: new Date().toISOString()
            };
            this.emitStatus(payload);
            return { success: true, status: 'not-available', currentVersion, message: payload.message };
        }

        try {
            if (this.autoUpdater && this.supportsInPlaceAutoUpdate()) {
                await this.autoUpdater.checkForUpdates();
                return {
                    success: true,
                    status: this.lastStatus?.status || 'checking',
                    currentVersion,
                    latestVersion: this.lastStatus?.latestVersion,
                    message: this.lastStatus?.message
                };
            }
            return await this.checkViaGitHubApi(silent);
        } catch (err: any) {
            if (!silent) {
                this.emitStatus({
                    status: 'error',
                    currentVersion,
                    message: err?.message || 'Unable to check for updates'
                });
            }
            return { success: false, currentVersion, error: err?.message || 'Unable to check for updates' };
        }
    }

    private static async checkViaGitHubApi(silent = false): Promise<{ success: boolean; status?: string; latestVersion?: string; currentVersion?: string; message?: string; error?: string }> {
        const currentVersion = app.getVersion();
        if (!silent) {
            this.emitStatus({ status: 'checking', currentVersion });
        }

        const release = await fetchLatestGitHubRelease();
        if (!release) {
            const msg = 'You are on the latest version (no published releases found yet).';
            if (!silent) {
                this.emitStatus({
                    status: 'not-available',
                    currentVersion,
                    message: msg
                });
            }
            return { success: true, status: 'not-available', currentVersion, message: msg };
        }

        const latestVersion = String(release.tag_name || '').replace(/^v/i, '');

        if (latestVersion && compareSemver(latestVersion, currentVersion) > 0) {
            const directAsset = selectAssetForPlatform(release.assets || []);
            const downloadUrl = directAsset || release.html_url || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
            this.manualFallbackUrl = downloadUrl;
            this.notifyNewVersion(latestVersion);
            const msg = `Version v${latestVersion} is available.`;
            this.emitStatus({
                status: 'available',
                currentVersion,
                latestVersion,
                canAutoInstall: false,
                downloadUrl,
                releaseNotes: typeof release.body === 'string' ? release.body.slice(0, 600) : undefined,
                message: msg
            });
            return { success: true, status: 'available', currentVersion, latestVersion, message: msg };
        }

        const upToDateMsg = 'You are on the latest version.';
        if (!silent) {
            this.emitStatus({
                status: 'not-available',
                currentVersion,
                latestVersion: latestVersion || currentVersion,
                message: upToDateMsg
            });
        }
        return { success: true, status: 'not-available', currentVersion, latestVersion: latestVersion || currentVersion, message: upToDateMsg };
    }

    static async downloadUpdate(): Promise<{ success: boolean; error?: string }> {
        try {
            if (this.autoUpdater && this.supportsInPlaceAutoUpdate() && this.lastStatus?.canAutoInstall) {
                await this.autoUpdater.downloadUpdate();
                return { success: true };
            }
            const targetUrl = this.lastStatus?.downloadUrl
                || this.manualFallbackUrl
                || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
            await shell.openExternal(targetUrl);
            return { success: true };
        } catch (err: any) {
            this.emitStatus({
                status: 'error',
                currentVersion: app.getVersion(),
                message: err?.message || 'Failed to download update'
            });
            return { success: false, error: err?.message };
        }
    }

    static installUpdate(): void {
        if (this.autoUpdater && this.supportsInPlaceAutoUpdate()) {
            this.autoUpdater.quitAndInstall(false, true);
        }
    }

    private static notifyNewVersion(latestVersion: string) {
        if (!latestVersion || this.lastNotifiedVersion === latestVersion) return;
        this.lastNotifiedVersion = latestVersion;

        try {
            if (Notification.isSupported()) {
                const notif = new Notification({
                    title: 'Environment Variables Manager — Update Available',
                    body: `Version v${latestVersion} is available. Click to open the app and install.`
                });
                notif.on('click', () => {
                    const win = this.getMainWindow();
                    if (win) {
                        if (win.isMinimized()) win.restore();
                        win.focus();
                    }
                });
                notif.show();
            }
        } catch {
            // Ignore notification failures on headless/unsupported desktops
        }
    }

    private static emitStatus(payload: UpdateStatusPayload) {
        const enriched: UpdateStatusPayload = {
            ...payload,
            checkedAt: payload.checkedAt || (payload.status !== 'checking' ? new Date().toISOString() : undefined)
        };
        this.lastStatus = enriched;
        BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) {
                win.webContents.send('update-status', enriched);
            }
        });
    }
}
