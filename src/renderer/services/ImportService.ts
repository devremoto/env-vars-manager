import { state } from '../state.js';
import { $, showToast, showLoading, SENSITIVE_KEYWORDS } from '../utils.js';
import { actionService } from './ActionService.js';
import { EnvVar } from '../types.js';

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

function tryParseJsonOrSnippet(rawText: string): { matched: boolean; data?: any } {
    const cleaned = stripJsonCommentsAndTrailingCommas(rawText);
    if (!cleaned) return { matched: false };

    // 1. Full JSON object or array
    if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
        try {
            const parsed = JSON.parse(cleaned);
            if (parsed !== null && typeof parsed === 'object') {
                return { matched: true, data: parsed };
            }
        } catch {
            // Fall through to snippet recovery
        }
    }

    const withoutEndComma = cleaned.replace(/,\s*$/, '').trim();

    // 2. JSON property snippet: `"Key": value` or `"A": { ... }, "B": "val"`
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

    // 3. Comma-separated JSON objects snippet: `{ "name": "A", "value": "1" }, { ... }`
    if (withoutEndComma.startsWith('{')) {
        try {
            const parsed = JSON.parse(`[${withoutEndComma}]`);
            if (Array.isArray(parsed)) {
                return { matched: true, data: parsed };
            }
        } catch {
            // Not a valid JSON array snippet
        }
    }

    return { matched: false };
}

export function parseImportText(rawText: string, separator: string = '__'): EnvVar[] {
    const text = rawText.trim();
    if (!text) return [];
    const sep = separator || '__';

    const jsonResult = tryParseJsonOrSnippet(text);
    if (jsonResult.matched) {
        const data = jsonResult.data;
        if (Array.isArray(data)) {
            return data
                .map(item => ({
                    name: item.name !== undefined ? String(item.name) : String(Object.keys(item)[0] ?? ''),
                    value: item.value !== undefined ? String(item.value) : String(Object.values(item)[0] ?? ''),
                    isSystem: !!item.isSystem,
                    isProtected: !!item.isProtected
                }))
                .filter(item => !!item.name);
        }

        const flatten = (obj: any, prefix = ''): { name: string; value: string }[] => {
            const items: { name: string; value: string }[] = [];
            if (Array.isArray(obj)) {
                obj.forEach((val, idx) => {
                    const newKey = prefix ? `${prefix}${sep}${idx + 1}` : String(idx + 1);
                    if (val !== null && typeof val === 'object') {
                        items.push(...flatten(val, newKey));
                    } else {
                        items.push({ name: newKey, value: String(val ?? '') });
                    }
                });
            } else {
                for (const [key, value] of Object.entries(obj)) {
                    const newKey = prefix ? `${prefix}${sep}${key}` : key;
                    if (value !== null && typeof value === 'object') {
                        items.push(...flatten(value, newKey));
                    } else {
                        items.push({ name: newKey, value: String(value ?? '') });
                    }
                }
            }
            return items;
        };

        return flatten(data).map(item => ({
            name: item.name,
            value: item.value,
            isSystem: false
        }));
    }

    // If it clearly started like broken JSON (`{` or `[`), throw so caller can show parse error
    if (text.startsWith('{') || text.startsWith('[')) {
        JSON.parse(text);
    }

    // Parse as KEY=VALUE lines
    const vars: EnvVar[] = [];
    const lines = text.split(/\r?\n/);
    lines.forEach(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return;

        const firstEqual = trimmed.indexOf('=');
        if (firstEqual > 0) {
            const name = trimmed.substring(0, firstEqual).trim();
            const rawVal = trimmed.substring(firstEqual + 1).trim();
            let value = rawVal;
            if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
                const inner = rawVal.slice(1, -1);
                value = /\\["\\rn]/.test(inner)
                    ? inner.replace(/\\(["\\rn])/g, (_m, ch) => ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch)
                    : inner;
            } else if (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2) {
                value = rawVal.slice(1, -1);
            }
            if (name) vars.push({ name, value, isSystem: false });
        }
    });
    return vars;
}

export class ImportService {
    // Modal elements
    private importOverlay = $('import-modal-overlay');
    private importText = $('import-text-input') as HTMLTextAreaElement;
    private importPrefixInput = $('import-initial-prefix') as HTMLInputElement;
    private importSeparatorSelect = $('import-initial-separator') as HTMLSelectElement;
    private importPrefixPreview = $('import-prefix-preview');
    private btnImportFile = $('btn-import-file');
    private btnImportSave = $('import-modal-save');
    private btnImportCancel = $('import-modal-cancel');
    private btnImportClose = $('import-modal-close');
    private btnReveal = $('btn-import-reveal');
    private btnImportInfo = $('btn-import-info');
    private helpOverlay = $('import-help-overlay');
    private btnHelpClose = $('import-help-close');
    private btnHelpOk = $('import-help-ok');
    private isRevealed = false;

    constructor() {
        this.setupListeners();
    }

    private setupListeners() {
        if (!this.importOverlay) return;

        this.btnImportSave.onclick = () => this.handleTextImport();
        this.btnImportCancel.onclick = () => this.closeImportModal();
        this.btnImportClose.onclick = () => this.closeImportModal();
        this.btnImportFile.onclick = () => this.handleFileImport();
        
        this.importText.oninput = () => {
            this.updateRevealUI();
        };

        if (this.importPrefixInput) {
            this.importPrefixInput.oninput = () => this.updatePrefixPreview();
        }
        if (this.importSeparatorSelect) {
            this.importSeparatorSelect.onchange = () => this.updatePrefixPreview();
        }

        if (this.btnReveal) {
            this.btnReveal.onclick = () => {
                this.isRevealed = !this.isRevealed;
                this.updateRevealUI();
            };
        }

        if (this.btnImportInfo) {
            this.btnImportInfo.onclick = () => {
                if (this.helpOverlay) this.helpOverlay.classList.add('active');
            };
        }

        if (this.btnHelpClose) {
            this.btnHelpClose.onclick = () => {
                if (this.helpOverlay) this.helpOverlay.classList.remove('active');
            };
        }

        if (this.btnHelpOk) {
            this.btnHelpOk.onclick = () => {
                if (this.helpOverlay) this.helpOverlay.classList.remove('active');
            };
        }
    }

    private getPrefixConfig(): { defaultPrefix: string; defaultSeparator: string } {
        const defaultPrefix = this.importPrefixInput?.value.trim() || '';
        const defaultSeparator = this.importSeparatorSelect?.value || '__';
        return { defaultPrefix, defaultSeparator };
    }

    private updatePrefixPreview() {
        if (!this.importPrefixPreview) return;
        const { defaultPrefix, defaultSeparator } = this.getPrefixConfig();
        if (defaultPrefix) {
            this.importPrefixPreview.textContent = `Format: ${defaultPrefix}${defaultSeparator}[variable]`;
            this.importPrefixPreview.style.display = 'block';
        } else {
            this.importPrefixPreview.style.display = 'none';
        }
    }

    private updateRevealUI() {
        if (!this.importText || !this.btnReveal) return;
        
        const rawText = this.importText.value;
        const upper = rawText.toUpperCase();
        const hasSensitive = SENSITIVE_KEYWORDS.some(k => upper.includes(k.toUpperCase()));

        // Only show reveal button if we actually have sensitive content
        this.btnReveal.style.display = hasSensitive ? 'flex' : 'none';

        const label = $('import-reveal-label');
        if (label) label.textContent = this.isRevealed ? 'Hide' : 'Reveal';
        
        const icon = $('import-reveal-icon');
        if (icon) {
            icon.innerHTML = this.isRevealed
                ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>'
                : '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
        }

        // Apply protection ONLY if sensitive AND not revealed
        const shouldProtect = hasSensitive && !this.isRevealed;
        (this.importText.style as any).webkitTextSecurity = shouldProtect ? 'disc' : 'none';
        this.importText.style.filter = shouldProtect ? 'blur(4px)' : 'none';
    }

    openImportModal() {
        this.importText.value = '';
        if (this.importPrefixInput) this.importPrefixInput.value = '';
        if (this.importSeparatorSelect) this.importSeparatorSelect.value = '__';
        this.updatePrefixPreview();
        this.isRevealed = false;
        this.updateRevealUI();
        this.importOverlay.classList.add('active');
    }

    closeImportModal() {
        this.importOverlay.classList.remove('active');
    }

    async handleFileImport() {
        const { defaultPrefix, defaultSeparator } = this.getPrefixConfig();
        const result = await window.electronAPI.importEnvVars(defaultSeparator);
        if (result.success && result.vars) {
            this.closeImportModal();
            this.openImportReviewModal(result.vars, { defaultPrefix, defaultSeparator });
        } else if (result.error) {
            showToast(result.error, 'error');
        }
    }

    private handleTextImport() {
        const text = this.importText.value.trim();
        if (!text) {
            showToast('Please paste variables or select a file', 'warning');
            return;
        }

        const { defaultPrefix, defaultSeparator } = this.getPrefixConfig();

        try {
            const vars = parseImportText(text, defaultSeparator);

            if (vars.length > 0) {
                this.closeImportModal();
                this.openImportReviewModal(vars, { defaultPrefix, defaultSeparator });
            } else {
                showToast('No valid variables found in text', 'error');
            }
        } catch (e: any) {
            showToast('Failed to parse input. Ensure JSON/snippet is valid or use KEY=VALUE format.', 'error');
        }
    }

    openImportReviewModal(vars: EnvVar[], options?: { defaultPrefix?: string; defaultSeparator?: string }) {
        (window as any).openImportReviewModal(vars, options);
    }

    async processImport(varsToImport: EnvVar[]) {
        showLoading(true, 'Importing variables...');
        let successCount = 0;
        let failCount = 0;

        for (const v of varsToImport) {
            const isSensitive = SENSITIVE_KEYWORDS.some(k => v.name.toUpperCase().includes(k));
            const shouldProtect = !!v.isProtected || isSensitive;
            const result = await window.electronAPI.createEnvVar(v.name, v.value, v.isSystem, shouldProtect);
            if (result.success) successCount++;
            else failCount++;
        }

        await actionService.loadEnvVars(true);
        showLoading(false);
        if (failCount > 0) {
            showToast(`Imported ${successCount} variables, ${failCount} failed`, 'warning');
        }
    }
}

export const importService = typeof document !== 'undefined' ? new ImportService() : (null as any);
