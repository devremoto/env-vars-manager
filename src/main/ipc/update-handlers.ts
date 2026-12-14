import { app, ipcMain } from 'electron';
import { UpdateService } from '../services/update-service';

export class UpdateHandlers {
    static register() {
        ipcMain.handle('get-app-version', () => app.getVersion());
        ipcMain.handle('get-last-update-status', () => UpdateService.getLastStatus());
        ipcMain.handle('check-for-updates', async () => UpdateService.checkForUpdates(false));
        ipcMain.handle('download-update', async () => UpdateService.downloadUpdate());
        ipcMain.handle('install-update', () => {
            UpdateService.installUpdate();
            return { success: true };
        });
    }
}
