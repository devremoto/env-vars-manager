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

function stripJsonCommentsAndTrailingCommas(input: string): string {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        const next = input[i + 1];
        if (inString) {
            out += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
            continue;
        }
        if (ch === '/' && next === '/') {
            while (i < input.length && input[i] !== '\n') i++;
            if (i < input.length) out += '\n';
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i++;
            i++;
            continue;
        }
        out += ch;
    }

    // Remove trailing commas before } or ] (string-aware)
    let cleaned = '';
    inString = false;
    escaped = false;
    for (let i = 0; i < out.length; i++) {
        const ch = out[i];
        if (inString) {
            cleaned += ch;
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            cleaned += ch;
            continue;
        }
        if (ch === ',') {
            let j = i + 1;
            while (j < out.length && /\s/.test(out[j])) j++;
            if (out[j] === '}' || out[j] === ']') continue;
        }
        cleaned += ch;
    }
    return cleaned.trim();
}

export function tryParseJsonOrSnippet(rawText: string): { matched: boolean; data?: any } {
    const cleaned = stripJsonCommentsAndTrailingCommas(rawText);
    if (!cleaned) return { matched: false };

    // 1. Direct valid JSON object or array
    if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
        try {
            const parsed = JSON.parse(cleaned);
            if (parsed !== null && typeof parsed === 'object') {
                return { matched: true, data: parsed };
            }
        } catch {
            // Fall through to snippet recovery (e.g. multiple sibling objects)
        }
    }

    // Remove trailing comma at the end of a pasted snippet
    const withoutEndComma = cleaned.replace(/,\s*$/, '').trim();

    // 2. JSON object property snippet: `"Key": value` or `"A": { ... }, "B": 2`
    if (withoutEndComma.startsWith('"')) {
        try {
            const parsed = JSON.parse(`{${withoutEndComma}}`);
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return { matched: true, data: parsed };
            }
        } catch {
            // Not a valid JSON property snippet
        }
    }

    // 3. Multiple comma-separated JSON objects snippet: `{...}, {...}`
    if (withoutEndComma.startsWith('{')) {
        try {
            const parsed = JSON.parse(`[${withoutEndComma}]`);
            if (Array.isArray(parsed)) {
                return { matched: true, data: parsed };
            }
        } catch {
            // Not a JSON array snippet
        }
    }

    return { matched: false };
}

export function parseImportContent(content: string, ext: string, separator: string = '__'): { name: string; value: string }[] {
    const vars: { name: string; value: string }[] = [];
    const normalizedExt = ext.toLowerCase();
    const sep = separator || '__';

    if (normalizedExt === '.json') {
        const parsedRes = tryParseJsonOrSnippet(content);
        const data = parsedRes.matched ? parsedRes.data : JSON.parse(content);
        if (Array.isArray(data)) {
            vars.push(...data.map(item => ({
                name: item.name !== undefined ? String(item.name) : String(Object.keys(item)[0] ?? ''),
                value: item.value !== undefined ? String(item.value) : String(Object.values(item)[0] ?? '')
            })).filter(v => !!v.name));
        } else if (data !== null && typeof data === 'object') {
            const flatten = (obj: any, prefix = '') => {
                if (Array.isArray(obj)) {
                    obj.forEach((val, idx) => {
                        const newKey = prefix ? `${prefix}${sep}${idx + 1}` : String(idx + 1);
                        if (val !== null && typeof val === 'object') {
                            flatten(val, newKey);
                        } else {
                            vars.push({ name: newKey, value: String(val ?? '') });
                        }
                    });
                } else {
                    for (const [key, val] of Object.entries(obj)) {
                        const newKey = prefix ? `${prefix}${sep}${key}` : key;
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
                const rawVal = trimmed.substring(idx + 1).trim();
                let value = rawVal;
                if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
                    const inner = rawVal.slice(1, -1);
                    value = /\\["\\rn]/.test(inner)
                        ? inner.replace(/\\(["\\rn])/g, (_m, ch) => ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch)
                        : inner;
                } else if (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2) {
                    value = rawVal.slice(1, -1);
                }
                if (name) vars.push({ name, value });
            }
        });
    }

    return vars;
}

export class ExportHandlers {
    static register(getMainWindow: () => BrowserWindow | null) {
        ipcMain.handle('export-env-vars', async (_event, vars, format, isMasked, mode = 'standard', extraParam = '', action, excludeProtected = false, maskBlank = false, stripPrefix = false) => {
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
            } else if (format === 'json-hierarchy') {
                defaultExt = 'json';
                fileName = 'env-vars-hierarchy.json';
            } else if (format === 'env') {
                defaultExt = 'env';
                fileName = '.env';
            }

            // Format-specific defaults per Export Handling Strategy
            let finalAction = action;
            if (!finalAction) {
                if (['html', 'pdf', 'json', 'json-hierarchy'].includes(format)) finalAction = 'browser';
                else if (format === 'docx') finalAction = 'editor';
                else finalAction = 'save';
            }
            if (format === 'docx' && finalAction === 'browser') {
                finalAction = 'editor';
            }

            let filePath: string | undefined;

            if (finalAction === 'save') {
                const filters: { name: string; extensions: string[] }[] = [];
                if (format === 'json' || format === 'json-hierarchy') filters.push({ name: 'JSON', extensions: ['json'] });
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
                filePath,
                stripPrefix
            );
        });

        ipcMain.handle('import-env-vars', async (_event, separator: string = '__'): Promise<{ success: boolean; vars?: any[]; error?: string }> => {
            const mainWindow = getMainWindow();
            if (!mainWindow) return { success: false, error: 'No main window' };

            try {
                let filePath: string;
                if (process.env.ENV_VARS_TEST_MODE === '1' && process.env.ENV_VARS_TEST_IMPORT_FILE) {
                    filePath = process.env.ENV_VARS_TEST_IMPORT_FILE;
                } else {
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
                    filePath = result.filePaths[0];
                }

                const content = fs.readFileSync(filePath, 'utf-8');
                const ext = path.extname(filePath).toLowerCase();
                const vars = parseImportContent(content, ext, separator);

                return { success: true, vars };
            } catch (err: any) {
                return { success: false, error: err.message };
            }
        });
    }
}
