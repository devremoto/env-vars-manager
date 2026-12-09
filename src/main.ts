import { app, BrowserWindow, nativeImage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { initDB } from './db';
import { PathService } from './main/services/path-service';
import { IpcManager } from './main/ipc-manager';

if (process.platform === 'win32') {
    app.setAppUserModelId('com.envvarsmanager.app');
}

const isTestMode = process.env.ENV_VARS_TEST_MODE === '1';
const isHeadless = isTestMode || process.env.ENV_VARS_HEADLESS === '1';

if (process.env.ENV_VARS_USER_DATA) {
    app.setPath('userData', process.env.ENV_VARS_USER_DATA);
}

if (!app.isPackaged && !isHeadless) {
    try {
        require('electron-reloader')(module, {
            debug: true,
            watchRenderer: true,
            ignore: [/main\.js$/, /protected-vars\.json$/]
        });
    } catch (err) {
        console.error('electron-reloader error:', err);
    }
}

let mainWindow: BrowserWindow | null = null;

// Enforce single instance so launching from Start Menu / Desktop focuses the running window
const gotSingleInstanceLock = isHeadless ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });
}

function resolveAppIcon(): Electron.NativeImage | string | undefined {
    const candidates = process.platform === 'win32'
        ? [
            path.join(process.resourcesPath, 'icon.ico'),
            path.join(__dirname, '..', 'build', 'icon.ico'),
            path.join(__dirname, 'renderer', 'icon.png')
        ]
        : [
            path.join(__dirname, 'renderer', 'icon.png'),
            path.join(__dirname, '..', 'build', 'icon.png')
        ];

    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            const img = nativeImage.createFromPath(candidate);
            if (!img.isEmpty()) return img;
            return candidate;
        }
    }
    return undefined;
}

function createWindow(): void {
    const appIcon = resolveAppIcon();
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 840,
        minWidth: 900,
        minHeight: 600,
        show: !isHeadless,
        title: 'Environment Variables Manager',
        icon: appIcon,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
        frame: false,
        titleBarStyle: 'hidden',
        backgroundColor: '#0a0a1a',
    });

    if (appIcon && process.platform === 'win32' && typeof appIcon !== 'string') {
        mainWindow.setIcon(appIcon);
    }

    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

if (gotSingleInstanceLock) {
    app.whenReady().then(async () => {
        PathService.initialize();
        await initDB();
        IpcManager.register(() => mainWindow);
        createWindow();
    });
}

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});
