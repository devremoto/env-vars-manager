import * as fs from 'fs';
import * as os from 'os';
import * as url from 'url';
import { BrowserWindow, shell } from 'electron';
import { openInBrowserWithLocalServer } from './browser-preview';

function escapeHtml(text: string): string {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export class ExportService {
    static stripVarPrefix(name: string): string {
        const raw = String(name ?? '');
        const cleaned = raw.replace(/^(__|:)+/, '');
        const match = cleaned.match(/^.+?(__|:)(.+)$/);
        return match ? match[2] : raw;
    }

    static async handleExport(
        vars: any[],
        format: string,
        isMasked: boolean,
        mode: string,
        extraParam: string,
        finalAction: string,
        excludeProtected: boolean,
        maskBlank: boolean,
        filePath: string | undefined,
        stripPrefix: boolean = false
    ): Promise<{ success: boolean; filePath?: string; error?: string }> {
        try {
            const isTestMode = process.env.ENV_VARS_TEST_MODE === '1';
            const openExternalSafe = (target: string) => { if (!isTestMode) shell.openExternal(target); };
            const openPathSafe = (target: string) => { if (!isTestMode) shell.openPath(target); };
            const varsToProcess = excludeProtected ? vars.filter(v => !v.isProtected) : vars;
            const maskString = maskBlank ? '' : '********';
            const maskedVars = varsToProcess.map(v => ({
                ...v,
                name: stripPrefix ? this.stripVarPrefix(v.name) : v.name,
                value: (v.isProtected && isMasked) ? maskString : (v.value ?? '')
            }));

            if (format === 'json') {
                const content = JSON.stringify(maskedVars, null, 2);
                if (finalAction === 'browser') {
                    openInBrowserWithLocalServer(content, 'application/json', 'export.json');
                    return { success: true };
                }
                if (filePath) fs.writeFileSync(filePath, content, 'utf-8');
                if (finalAction === 'editor' && filePath) openPathSafe(filePath);
                return { success: true, filePath };
            }

            if (format === 'json-hierarchy') {
                const content = JSON.stringify(this.buildHierarchicalJson(maskedVars, true), null, 2) + '\n';
                if (finalAction === 'browser') {
                    openInBrowserWithLocalServer(content, 'application/json', 'export-hierarchy.json');
                    return { success: true };
                }
                if (filePath) fs.writeFileSync(filePath, content, 'utf-8');
                if (finalAction === 'editor' && filePath) openPathSafe(filePath);
                return { success: true, filePath };
            }

            if (format === 'csv') {
                const content = ['Name,Value,Group', ...maskedVars.map(v => `"${String(v.name).replace(/"/g, '""')}","${String(v.value).replace(/"/g, '""')}","${String(v.groupName || '').replace(/"/g, '""')}"`)].join('\n');
                if (finalAction === 'browser') {
                    openInBrowserWithLocalServer(content, 'text/csv', 'export.csv');
                    return { success: true };
                }
                if (filePath) fs.writeFileSync(filePath, content, 'utf-8');
                if (finalAction === 'editor' && filePath) openPathSafe(filePath);
                return { success: true, filePath };
            }

            if (format === 'txt' || format === 'env') {
                const content = maskedVars.map(v => {
                    const formattedValue = this.formatKeyValueValue(v.value);
                    const line = `${v.name}=${formattedValue}`;
                    return (v.isProtected && isMasked) ? (format === 'env' ? `# ${line}` : line) : line;
                }).join('\n');
                if (finalAction === 'browser') {
                    openInBrowserWithLocalServer(content, 'text/plain', format === 'env' ? '.env' : 'export.txt');
                    return { success: true };
                }
                if (filePath) fs.writeFileSync(filePath, content, 'utf-8');
                if (finalAction === 'editor' && filePath) openPathSafe(filePath);
                return { success: true, filePath };
            }

            if (format === 'script') {
                const content = this.generateScript(maskedVars, mode, extraParam, stripPrefix);
                if (finalAction === 'browser') {
                    let [targetOs, winCmd] = (mode === 'standard' || mode === 'aws' || mode === 'azure' || mode === 'terraform')
                        ? (extraParam || '|').split('|')
                        : [os.platform() === 'win32' ? 'windows' : 'linux', 'set'];

                    targetOs = targetOs || (os.platform() === 'win32' ? 'windows' : 'linux');
                    winCmd = winCmd || 'set';
                    const isWin = targetOs === 'windows';

                    let filename = isWin ? 'export.bat' : 'export.sh';
                    let contentType = 'text/plain';

                    if (mode === 'terraform') filename = 'variables.tfvars';
                    if (isWin && winCmd === 'powershell') filename = 'export.ps1';
                    if (mode === 'appsettings') {
                        const env = (extraParam || '').split('|')[0];
                        filename = env ? `appsettings.${env}.json` : 'appsettings.json';
                        contentType = 'application/json';
                    }

                    openInBrowserWithLocalServer(content, contentType, filename);
                    return { success: true };
                } else if (filePath) {
                    fs.writeFileSync(filePath, content, 'utf-8');
                    if (finalAction === 'editor') openPathSafe(filePath);
                    return { success: true, filePath };
                }
            }

            if (format === 'html') {
                const htmlContent = this.generateHtml(maskedVars);
                if (!filePath) return { success: false, error: 'Missing export file path' };
                fs.writeFileSync(filePath, htmlContent, 'utf-8');
                if (finalAction === 'browser') {
                    openExternalSafe(url.pathToFileURL(filePath).toString());
                } else if (finalAction === 'editor') {
                    openPathSafe(filePath);
                }
                return { success: true, filePath };
            }

            if (format === 'pdf') {
                if (!filePath) return { success: false, error: 'Missing export file path' };
                const htmlContent = this.generateHtml(maskedVars);
                const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true } });
                try {
                    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
                    const pdfData = await win.webContents.printToPDF({ printBackground: true, landscape: true });
                    fs.writeFileSync(filePath, pdfData);
                } finally {
                    if (!win.isDestroyed()) win.close();
                }

                if (finalAction === 'browser') {
                    openExternalSafe(url.pathToFileURL(filePath).toString());
                } else if (finalAction === 'editor') {
                    openPathSafe(filePath);
                }
                return { success: true, filePath };
            }

            if (format === 'docx') {
                if (!filePath) return { success: false, error: 'Missing export file path' };
                const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, BorderStyle } = require('docx');
                const tableRows: any[] = [];
                let currentGroup: string | undefined | null = null;

                const standardBorder = { color: 'e2e8f0', size: 1, style: BorderStyle.SINGLE };
                const noBorder = { style: BorderStyle.NIL };

                maskedVars.forEach(v => {
                    if (v.groupName !== currentGroup) {
                        currentGroup = v.groupName;
                        tableRows.push(new TableRow({
                            children: [
                                new TableCell({
                                    children: [new Paragraph({
                                        children: [new TextRun({ text: (currentGroup || 'General Variables').toUpperCase(), bold: true, size: 20, color: '5b4bdb', font: 'Segoe UI' })],
                                        spacing: { before: 120, after: 80 }
                                    })],
                                    columnSpan: 2,
                                    shading: { fill: 'f1f5f9' },
                                    borders: { top: standardBorder, bottom: standardBorder, left: noBorder, right: noBorder },
                                    margins: { left: 200, right: 200 }
                                })
                            ]
                        }));
                        tableRows.push(new TableRow({
                            children: [
                                new TableCell({
                                    children: [new Paragraph({
                                        children: [new TextRun({ text: 'VARIABLE NAME', bold: true, size: 16, color: '64748b', font: 'Segoe UI' })]
                                    })],
                                    shading: { fill: 'f8fafc' },
                                    width: { size: 40, type: WidthType.PERCENTAGE },
                                    borders: { bottom: standardBorder, left: noBorder, right: noBorder },
                                    margins: { top: 100, bottom: 100, left: 200 }
                                }),
                                new TableCell({
                                    children: [new Paragraph({
                                        children: [new TextRun({ text: 'CURRENT VALUE', bold: true, size: 16, color: '64748b', font: 'Segoe UI' })]
                                    })],
                                    shading: { fill: 'f8fafc' },
                                    width: { size: 60, type: WidthType.PERCENTAGE },
                                    borders: { bottom: standardBorder, left: noBorder, right: noBorder },
                                    margins: { top: 100, bottom: 100, left: 200 }
                                })
                            ]
                        }));
                    }

                    tableRows.push(new TableRow({
                        children: [
                            new TableCell({
                                children: [new Paragraph({
                                    children: [new TextRun({ text: String(v.name), color: '7c6aff', bold: true, size: 18, font: 'Segoe UI' })]
                                })],
                                width: { size: 40, type: WidthType.PERCENTAGE },
                                borders: { bottom: standardBorder, left: noBorder, right: noBorder },
                                margins: { top: 100, bottom: 100, left: 200 }
                            }),
                            new TableCell({
                                children: [new Paragraph({
                                    children: [new TextRun({ text: String(v.value), color: '475569', size: 18, font: 'Consolas' })]
                                })],
                                width: { size: 60, type: WidthType.PERCENTAGE },
                                borders: { bottom: standardBorder, left: noBorder, right: noBorder },
                                margins: { top: 100, bottom: 100, left: 200 }
                            })
                        ]
                    }));
                });

                const doc = new Document({
                    sections: [{
                        children: [
                            new Paragraph({
                                children: [new TextRun({ text: 'Environment Variables', color: '7c6aff', size: 48, bold: true, font: 'Segoe UI' })],
                                spacing: { after: 120 }
                            }),
                            new Paragraph({
                                children: [new TextRun({ text: `Exported on ${new Date().toLocaleString()}`, color: '64748b', size: 18, font: 'Segoe UI' })],
                                spacing: { after: 360 }
                            }),
                            new Table({
                                width: { size: 100, type: WidthType.PERCENTAGE },
                                rows: tableRows,
                                borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder }
                            })
                        ]
                    }]
                });

                const buffer = await Packer.toBuffer(doc);
                fs.writeFileSync(filePath, buffer);
                if (finalAction === 'editor' || finalAction === 'browser') {
                    openPathSafe(filePath);
                }
                return { success: true, filePath };
            }

            return { success: false, error: `Unsupported format: ${format}` };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    private static formatKeyValueValue(rawValue: any): string {
        const val = String(rawValue ?? '');
        const hasQuotesOrNewlines = val.includes('"') || val.includes('\n') || val.includes('\r');
        if (val.includes('=') || hasQuotesOrNewlines) {
            const escaped = hasQuotesOrNewlines
                ? val
                    .replace(/\\/g, '\\\\')
                    .replace(/"/g, '\\"')
                    .replace(/\r/g, '\\r')
                    .replace(/\n/g, '\\n')
                : val;
            return `"${escaped}"`;
        }
        return val;
    }

    static buildHierarchicalJson(maskedVars: any[], includePrefix: boolean = true): any {
        const data: any = {};
        maskedVars.forEach(v => {
            let name = String(v.name ?? '');
            if (!includePrefix) {
                name = this.stripVarPrefix(name);
            }

            const val = v.value;
            const pathParts = name.split(/__|:/).filter((p: string) => !!p);
            if (pathParts.length === 0) {
                if (name) data[name] = val;
                return;
            }

            let curr = data;
            for (let i = 0; i < pathParts.length; i++) {
                const seg = pathParts[i];
                if (i === pathParts.length - 1) {
                    curr[seg] = val;
                } else {
                    if (!curr[seg] || typeof curr[seg] !== 'object') curr[seg] = {};
                    curr = curr[seg];
                }
            }
        });

        const convertToArray = (obj: any): any => {
            if (obj === null || typeof obj !== 'object') return obj;
            const keys = Object.keys(obj);
            const isAllNumeric = keys.length > 0 && keys.every(k => /^\d+$/.test(k));
            if (isAllNumeric) {
                const sortedKeys = keys.map(Number).sort((a, b) => a - b);
                const minKey = sortedKeys[0];
                const arr: any[] = [];
                keys.forEach(k => {
                    const index = parseInt(k, 10);
                    const arrayIdx = minKey === 1 ? index - 1 : index;
                    if (arrayIdx >= 0) arr[arrayIdx] = convertToArray(obj[k]);
                });
                return arr;
            }
            Object.keys(obj).forEach(k => { obj[k] = convertToArray(obj[k]); });
            return obj;
        };

        return convertToArray(data);
    }

    private static generateScript(maskedVars: any[], mode: string, extraParam: string, alreadyStripped: boolean = false): string {
        if (mode === 'appsettings') {
            const [, includePrefixStr] = (extraParam || '').split('|');
            const includePrefix = alreadyStripped ? true : (includePrefixStr !== 'false');
            const finalData = this.buildHierarchicalJson(maskedVars, includePrefix);
            return JSON.stringify(finalData, null, 2) + '\n';
        }

        let [targetOs, winCmd] = (mode === 'standard' || mode === 'aws' || mode === 'azure' || mode === 'terraform') 
            ? (extraParam || '|').split('|') 
            : [os.platform() === 'win32' ? 'windows' : 'linux', 'set'];
        
        targetOs = targetOs || (os.platform() === 'win32' ? 'windows' : 'linux');
        winCmd = winCmd || 'set';
        const isWin = targetOs === 'windows';
        const lines: string[] = [];

        if (isWin && mode === 'standard') lines.push('@echo off');
        if (mode === 'github') {
            lines.push('echo Y | gh auth login --web --git-protocol https\n');
        }

        if (!isWin && mode === 'standard') {
            lines.push('cat <<EOF >> ~/.bashrc');
        }

        maskedVars.forEach(v => {
            const name = v.name;
            const val = v.value;
            let line = '';

            if (mode === 'standard') {
                if (isWin) {
                    if (winCmd === 'setx') line = `setx ${name} "${val}"`;
                    else if (winCmd === 'powershell') line = `[Environment]::SetEnvironmentVariable("${name}", "${val}", "User")`;
                    else line = `set "${name}=${val}"`;
                } else {
                    line = `export ${name}="${val}"`;
                }
            } else if (mode === 'aws') {
                line = `export AWS_${name.toUpperCase()}="${val}"`;
            } else if (mode === 'azure') {
                line = `az configure --defaults ${name}="${val}"`;
            } else if (mode === 'terraform') {
                line = `${name.toLowerCase()} = "${val}"`;
            } else if (mode === 'github') {
                const repoFlag = extraParam ? ` --repo ${extraParam}` : '';
                line = `gh secret set ${name} -b"${val}"${repoFlag}`;
            }

            lines.push(line);
        });

        if (!isWin && mode === 'standard') {
            lines.push('EOF\nsource ~/.bashrc');
        }

        // Pause for better feedback
        if (mode !== 'terraform' && (isWin || mode !== 'standard')) {
            lines.push('');
            if (isWin) {
                if (winCmd === 'powershell') lines.push('Read-Host "Press any key to continue..."');
                else lines.push('pause');
            } else {
                lines.push('read -p "Press any key to continue..."');
            }
        }

        return lines.join('\n');
    }

    private static generateHtml(maskedVars: any[]): string {
        let rows = '';
        let currentGroup: string | undefined | null = null;
        maskedVars.forEach(v => {
            if (v.groupName !== currentGroup) {
                currentGroup = v.groupName;
                const groupTitle = escapeHtml((currentGroup || 'Ungrouped Variables').toUpperCase());
                rows += `<tr class="group-header"><td colspan="2">${groupTitle}</td></tr>`;
                rows += `<tr class="col-headers"><th>NAME</th><th>VALUE</th></tr>`;
            }
            rows += `<tr><td class="var-name">${escapeHtml(v.name)}</td><td class="var-value">${escapeHtml(v.value)}</td></tr>`;
        });

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>Environment Variables Export</title>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=JetBrains+Mono&display=swap');
        :root {
            --primary: #7c6aff;
            --primary-dark: #5b4bdb;
            --bg: #f8fafc;
            --card: #ffffff;
            --text: #1e293b;
            --text-muted: #64748b;
            --border: #e2e8f0;
        }
        body {
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
            background: var(--bg);
            color: var(--text);
            padding: 40px;
            margin: 0;
            line-height: 1.5;
        }
        .header { margin-bottom: 32px; }
        h1 { font-size: 28px; font-weight: 700; color: var(--primary); margin: 0; }
        .timestamp { font-size: 14px; color: var(--text-muted); margin-top: 4px; }
        .table-card {
            background: var(--card);
            border-radius: 16px;
            box-shadow: 0 10px 25px rgba(0,0,0,0.05);
            border: 1px solid var(--border);
            overflow: hidden;
        }
        table { width: 100%; border-collapse: collapse; margin: 0; }
        th, td { padding: 12px 20px; text-align: left; border-bottom: 1px solid var(--border); }
        .group-header {
            background: #f1f5f9;
            font-weight: 700;
            color: var(--primary-dark);
            font-size: 13px;
            letter-spacing: 0.04em;
        }
        .col-headers th {
            background: #f8fafc;
            color: var(--text-muted);
            font-size: 10px;
            border-bottom: 2px solid var(--border);
        }
        .var-name {
            font-family: 'JetBrains Mono', monospace;
            font-size: 13px;
            color: var(--primary-dark);
            font-weight: 600;
            width: 35%;
            word-break: break-word;
        }
        .var-value {
            font-family: 'JetBrains Mono', monospace;
            font-size: 12px;
            color: var(--text-muted);
            word-break: break-all;
        }
        tr:last-child td { border-bottom: none; }
        tr:hover td { background: #fbfcfe; }
    </style>
</head>
<body>
    <div class="header">
        <h1>Environment Variables</h1>
        <div class="timestamp">Exported on ${escapeHtml(new Date().toLocaleString())}</div>
    </div>
    <div class="table-card">
        <table>${rows}</table>
    </div>
</body>
</html>`;
    }
}

