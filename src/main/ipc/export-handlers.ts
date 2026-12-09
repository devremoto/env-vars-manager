import { ipcMain, dialog, BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ExportService } from '../services/export-service';

export function parseCsvLine(line: string): string[] {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"' && line[i + 1] === '"') {
                current += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                current += ch;
            }
        } else {
            if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                fields.push(current);
                current = '';
            } else {
                current += ch;
            }
        }
    }
    fields.push(current);
    return fields;
}

export function parseImportContent(content: string, ext: string): { name: string; value: string }[] {
    const vars: { name: string; value: string }[] = [];
    const normalizedExt = ext.toLowerCase();

    if (normalizedExt === '.json') {
        const data = JSON.parse(content);
        if (Array.isArray(data)) {
            vars.push(...data.map(item => ({
                name: item.name !== undefined ? String(item.name) : String(Object.keys(item)[0] ?? ''),
                value: item.value !== undefined ? String(item.value) : String(Object.values(item)[0] ?? '')
            })).filter(v => !!v.name));
        } else if (data !== null && typeof data === 'object') {
            const flatten = (obj: any, prefix = '') => {
                if (Array.isArray(obj)) {
                    obj.forEach((val, idx) => {
                        const newKey = prefix ? `${prefix}__${idx + 1}` : String(idx + 1);
                        if (val !== null && typeof val === 'object') {
                            flatten(val, newKey);
                        } else {
                            vars.push({ name: newKey, value: String(val ?? '') });
                        }
                    });
                } else {
                    for (const [key, val] of Object.entries(obj)) {
                        const newKey = prefix ? `${prefix}__${key}` : key;
                        if (val !== null && typeof val === 'object') {
                            flatten(val, newKey);
                        } else {
                            vars.push({ name: newKey, value: String(val ?? '') });
                        }
                    }
                }
            };
            flatten(data);
        }
    } else if (normalizedExt === '.csv') {
        const lines = content.split(/\r?\n/);
        lines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return;
            const parts = parseCsvLine(trimmed);
            if (parts.length >= 2) {
                const name = parts[0].trim();
                if (name.toLowerCase() === 'name' && parts[1].trim().toLowerCase() === 'value') return;
                const value = parts[1];
                if (name) vars.push({ name, value });
            }
        });
    } else {
        const lines = content.split(/\r?\n/);
        lines.forEach((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return;

            const idx = trimmed.indexOf('=');
            if (idx > 0) {
                const name = trimmed.substring(0, idx).trim();
                const value = trimmed.substring(idx + 1).trim()
                    .replace(/(^['"](.*)['"]$)/, '$2');
                if (name) vars.push({ name, value });
            }
        });
    }

    return vars;
}

export class ExportHandlers {
    static register(getMainWindow: () => BrowserWindow | null) {
        ipcMain.handle('export-env-vars', async (_event, vars, format, isMasked, mode = 'standard', extraParam = '', action, excludeProtected = false, maskBlank = false) => {
            const mainWindow = getMainWindow();
            if (!mainWindow) return { success: false, error: 'No main window' };

            let defaultExt = format;
            let fileName = `env-vars-export.${defaultExt}`;

            if (format === 'script') {
                const [targetOs, winCmd] = (extraParam || '|').split('|');
                const isWin = (targetOs || (os.platform() === 'win32' ? 'windows' : 'linux')) === 'windows';
                if (mode === 'appsettings') {
                    defaultExt = 'json';
                    const env = (extraParam || '').split('|')[0];
                    fileName = env ? `appsettings.${env}.json` : 'appsettings.json';
                } else if (mode === 'terraform') {
                    defaultExt = 'tfvars';
                    fileName = 'variables.tfvars';
                } else if (isWin && winCmd === 'powershell') {
                    defaultExt = 'ps1';
                    fileName = 'export.ps1';
                } else {
                    defaultExt = isWin ? 'bat' : 'sh';
                    fileName = `export.${defaultExt}`;
                }
            } else if (format === 'env') {
                defaultExt = 'env';
                fileName = '.env';
            }

            // Format-specific defaults per Export Handling Strategy
            let finalAction = action;
            if (!finalAction) {
                if (['html', 'pdf', 'json'].includes(format)) finalAction = 'browser';
                else if (format === 'docx') finalAction = 'editor';
                else finalAction = 'save';
            }
            if (format === 'docx' && finalAction === 'browser') {
                finalAction = 'editor';
            }

            let filePath: string | undefined;

            if (finalAction === 'save') {
                const filters: { name: string; extensions: string[] }[] = [];
                if (format === 'json') filters.push({ name: 'JSON', extensions: ['json'] });
                else if (format === 'csv') filters.push({ name: 'CSV', extensions: ['csv'] });
                else if (format === 'txt') filters.push({ name: 'Text', extensions: ['txt'] });
                else if (format === 'env') filters.push({ name: 'Env File', extensions: ['env'] });
                else if (format === 'html') filters.push({ name: 'HTML', extensions: ['html'] });
                else if (format === 'pdf') filters.push({ name: 'PDF', extensions: ['pdf'] });
                else if (format === 'docx') filters.push({ name: 'Word Document', extensions: ['docx'] });
                else if (format === 'script') {
                    if (mode === 'appsettings') filters.push({ name: 'JSON', extensions: ['json'] });
                    else if (mode === 'terraform') filters.push({ name: 'Terraform Variables', extensions: ['tfvars'] });
                    else filters.push({ name: 'Script', extensions: [defaultExt, 'bat', 'cmd', 'ps1', 'sh'] });
                }

                const result = await dialog.showSaveDialog(mainWindow, {
                    title: 'Save Export',
                    defaultPath: path.join(os.homedir(), fileName),
                    filters
                });
                if (result.canceled || !result.filePath) return { success: false, error: 'cancelled' };
                filePath = result.filePath;
            } else {
                // Skip save dialog for browser / editor actions — write to tmpdir
                filePath = path.join(os.tmpdir(), `env-vars-export_${Date.now()}.${defaultExt}`);
            }

            return ExportService.handleExport(
                vars,
                format,
                isMasked,
                mode,
                extraParam,
                finalAction,
                excludeProtected,
                maskBlank,
                filePath
            );
        });

        ipcMain.handle('import-env-vars', async (): Promise<{ success: boolean; vars?: any[]; error?: string }> => {
            const mainWindow = getMainWindow();
            if (!mainWindow) return { success: false, error: 'No main window' };

            try {
                const result = await dialog.showOpenDialog(mainWindow, {
                    title: 'Import Variables',
                    properties: ['openFile'],
                    filters: [
                        { name: 'Environment Variables', extensions: ['env', 'json', 'txt', 'csv'] },
                        { name: 'All Files', extensions: ['*'] }
                    ]
                });

                if (result.canceled || result.filePaths.length === 0) {
                    return { success: false };
                }

                const filePath = result.filePaths[0];
                const content = fs.readFileSync(filePath, 'utf-8');
                const ext = path.extname(filePath).toLowerCase();
                const vars = parseImportContent(content, ext);

                return { success: true, vars };
            } catch (err: any) {
                return { success: false, error: err.message };
            }
        });
    }
}
