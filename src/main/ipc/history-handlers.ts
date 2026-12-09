import { ipcMain } from 'electron';
import * as fs from 'fs';
import { getHistory, getHistoryById, logHistory, deleteHistory, deleteHistoryByDay, upsertVariable, getVariableByName } from '../../db';
import { SystemProfileService } from '../services/system-profile-service';
import { PathService } from '../services/path-service';

export class HistoryHandlers {
    static register() {
        ipcMain.handle('get-var-history', async (_event, varName) => {
            return getHistory(varName);
        });

        ipcMain.handle('restore-var', async (_event, historyId) => {
            try {
                const record = await getHistoryById(historyId);
                if (!record) return { success: false, error: 'Invalid history record' };

                const valToRestore = (record.operation === 'UPDATE' || record.operation === 'RESTORE' || record.operation === 'OPTIMIZE' || record.operation === 'DELETE')
                    ? record.old_value
                    : (record.new_value !== null ? record.new_value : record.old_value);

                if (valToRestore === null) return { success: false, error: 'This record has no value to restore' };

                const { variable_name } = record;
                const existing = await getVariableByName(variable_name);
                const isSystem = existing?.scope === 'system';
                const currentVal = existing?.value ?? process.env[variable_name] ?? null;

                if (process.platform === 'win32') {
                    await SystemProfileService.setRegistryValue(variable_name, valToRestore, isSystem);
                } else {
                    SystemProfileService.updateShellProfile(SystemProfileService.getProfilePath(), variable_name, valToRestore);
                }

                process.env[variable_name] = valToRestore;

                // Restore protection state as recorded
                try {
                    const protectedList: string[] = fs.existsSync(PathService.protectedVarsPath)
                        ? JSON.parse(fs.readFileSync(PathService.protectedVarsPath, 'utf-8'))
                        : [];
                    const hasEntry = protectedList.includes(variable_name);
                    if (record.was_protected && !hasEntry) {
                        protectedList.push(variable_name);
                        fs.writeFileSync(PathService.protectedVarsPath, JSON.stringify(protectedList, null, 2), 'utf-8');
                    } else if (!record.was_protected && hasEntry) {
                        const updated = protectedList.filter(n => n !== variable_name);
                        fs.writeFileSync(PathService.protectedVarsPath, JSON.stringify(updated, null, 2), 'utf-8');
                    }
                } catch {
                    // ignore protection file sync error
                }

                await upsertVariable(variable_name, valToRestore, isSystem ? 'system' : 'user', !!record.was_protected, true);
                await logHistory(variable_name, 'RESTORE', currentVal, valToRestore, !!record.was_protected, historyId);

                return { success: true };
            } catch (err: any) {
                return { success: false, error: err.message };
            }
        });

        ipcMain.handle('delete-history', async (_event, ids) => {
            try {
                await deleteHistory(ids);
                return { success: true };
            } catch (err: any) {
                return { success: false, error: err.message };
            }
        });

        ipcMain.handle('delete-history-by-day', async (_event, dayISO) => {
            try {
                const deleted = await deleteHistoryByDay(dayISO);
                return { success: true, count: deleted };
            } catch (err: any) {
                return { success: false, error: err.message };
            }
        });
    }
}
