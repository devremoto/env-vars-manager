/**
 * Comprehensive UI End-to-End (E2E) Test Suite for Environment Variables Manager
 *
 * Exercises EVERY screen, view, toolbar control, modal, link, context menu item,
 * keyboard shortcut, import/export format, grouping/folder operation, optimization
 * preview/apply flow, OS Variables screen, and History workflow against the real
 * compiled Electron application.
 */

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const electronPath = require('electron');
const projectRoot = path.resolve(__dirname, '..', '..');

// ─── CDP Helpers ──────────────────────────────────────────────────────────────

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

async function waitForCdpTarget(port, timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/list`);
            if (res.ok) {
                const targets = await res.json();
                const page = targets.find(t => t.type === 'page' && t.url && t.url.includes('index.html'));
                if (page && page.webSocketDebuggerUrl) return page;
            }
        } catch {
            // still starting
        }
        await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for Electron CDP target on port ${port}`);
}

class CdpClient {
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.nextId = 1;
        this.pending = new Map();
        this.consoleErrors = [];
        this.pageExceptions = [];
    }

    async connect() {
        await new Promise((resolve, reject) => {
            this.ws = new WebSocket(this.wsUrl);
            this.ws.addEventListener('open', resolve);
            this.ws.addEventListener('error', reject);
            this.ws.addEventListener('message', (event) => {
                const msg = JSON.parse(String(event.data));
                if (msg.id && this.pending.has(msg.id)) {
                    const { resolve: res, reject: rej } = this.pending.get(msg.id);
                    this.pending.delete(msg.id);
                    if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
                    else res(msg.result);
                    return;
                }
                if (msg.method === 'Runtime.consoleAPICalled') {
                    const { type, args } = msg.params;
                    const text = (args || []).map(a => a.value ?? a.description ?? '').join(' ');
                    if (type === 'error' || text.includes('DOM ERROR')) {
                        this.consoleErrors.push(text);
                    }
                } else if (msg.method === 'Runtime.exceptionThrown') {
                    const details = msg.params.exceptionDetails;
                    const errText = details?.exception?.description || details?.text || 'Unknown exception';
                    this.pageExceptions.push(errText);
                }
            });
        });
        await this.send('Runtime.enable');
        await this.send('Page.enable');
    }

    send(method, params = {}) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    async eval(expression) {
        const res = await this.send('Runtime.evaluate', {
            expression: `(async () => { ${expression} })()`,
            awaitPromise: true,
            returnByValue: true
        });
        if (res.exceptionDetails) {
            const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
            throw new Error(`Renderer evaluation failed: ${msg}`);
        }
        return res.result?.value;
    }

    async waitFor(expression, description = 'condition', timeoutMs = 10000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            const ok = await this.eval(`return Boolean(${expression});`);
            if (ok) return true;
            await new Promise(r => setTimeout(r, 100));
        }
        throw new Error(`Timed out waiting for: ${description}`);
    }

    async click(selector, opts = {}) {
        const clicked = await this.eval(`
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return false;
            if (${Boolean(opts.ctrlKey || opts.shiftKey)}) {
                el.dispatchEvent(new MouseEvent('click', {
                    bubbles: true,
                    cancelable: true,
                    ctrlKey: ${Boolean(opts.ctrlKey)},
                    shiftKey: ${Boolean(opts.shiftKey)}
                }));
            } else {
                el.click();
            }
            return true;
        `);
        assert.strictEqual(clicked, true, `Element not found to click: ${selector}`);
    }

    async dblclick(selector) {
        const ok = await this.eval(`
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return false;
            el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
            return true;
        `);
        assert.strictEqual(ok, true, `Element not found to dblclick: ${selector}`);
    }

    async rightClick(selector) {
        const ok = await this.eval(`
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            el.dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: Math.max(10, rect.left + 10),
                clientY: Math.max(10, rect.top + 10)
            }));
            return true;
        `);
        assert.strictEqual(ok, true, `Element not found to right-click: ${selector}`);
    }

    async setValue(selector, value) {
        const ok = await this.eval(`
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return false;
            el.focus();
            el.value = ${JSON.stringify(value)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        `);
        assert.strictEqual(ok, true, `Input element not found: ${selector}`);
    }

    async pressKey(key, opts = {}) {
        await this.eval(`
            window.dispatchEvent(new KeyboardEvent('keydown', {
                key: ${JSON.stringify(key)},
                ctrlKey: ${Boolean(opts.ctrlKey)},
                metaKey: ${Boolean(opts.metaKey)},
                shiftKey: ${Boolean(opts.shiftKey)},
                bubbles: true,
                cancelable: true
            }));
        `);
    }

    close() {
        try { this.ws?.close(); } catch { /* ignore */ }
    }
}

// ─── Full Feature E2E Suite ───────────────────────────────────────────────────

async function runSuite() {
    const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'env-vars-e2e-'));
    const cdpPort = await getFreePort();
    const exportedFiles = [];

    const isWin = process.platform === 'win32';
    const optBaseDir = isWin
        ? 'C:\\E2E_Optimization_Base_Folder\\Subdirectory'
        : '/opt/e2e_optimization_base_folder/subdirectory';
    const optOrigPath = isWin
        ? `${optBaseDir}\\bin;D:\\Tools`
        : `${optBaseDir}/bin:/usr/local/tools`;

    const tmpImportFile = path.join(tmpUserData, 'e2e-file-import.json');
    fs.writeFileSync(tmpImportFile, JSON.stringify({ DB: { HOST: 'file-host', SECRET_KEY: 'file-secret' } }, null, 2), 'utf-8');

    const env = {
        ...process.env,
        ENV_VARS_TEST_MODE: '1',
        ENV_VARS_USER_DATA: tmpUserData,
        ENV_VARS_TEST_IMPORT_FILE: tmpImportFile,
        E2E_OPT_BASE_DIR: optBaseDir
    };
    delete env.ELECTRON_RUN_AS_NODE;

    const proc = spawn(electronPath, [
        `--remote-debugging-port=${cdpPort}`,
        '--no-sandbox',
        '--disable-gpu',
        projectRoot
    ], {
        cwd: projectRoot,
        env,
        stdio: ['ignore', 'pipe', 'pipe']
    });

    let stderrBuf = '';
    proc.stderr.on('data', d => { stderrBuf += d.toString(); });

    const results = [];
    let cdp = null;

    async function test(name, fn) {
        const start = Date.now();
        try {
            await fn();
            const ms = Date.now() - start;
            results.push({ name, passed: true, ms });
            console.log(`  PASS  ${name} (${ms}ms)`);
        } catch (err) {
            const ms = Date.now() - start;
            results.push({ name, passed: false, ms, error: err });
            console.error(`  FAIL  ${name} (${ms}ms)\n        ${err.stack || err.message}`);
        }
    }

    try {
        console.log('Launching Electron for full feature UI E2E suite...');
        const target = await waitForCdpTarget(cdpPort);
        cdp = new CdpClient(target.webSocketDebuggerUrl);
        await cdp.connect();

        // Stub clipboard writes in headless mode so copy tests verify exact copied text reliably
        await cdp.waitFor(
            `Number(document.getElementById('total-vars')?.textContent || 0) > 0 && document.getElementById('os-platform')?.textContent !== '-'`,
            'initial variables and OS info load',
            15000
        );
        await cdp.eval(`
            window.__e2eClipboard = '';
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: {
                    writeText: async (txt) => { window.__e2eClipboard = String(txt); },
                    readText: async () => window.__e2eClipboard
                }
            });
        `);

        console.log('\nRunning Full Feature UI End-to-End Tests:\n');

        // 1. Startup, OS Panel & Live Machine Values
        await test('1. Startup & OS Panel: Matches real machine OS info & loads variables', async () => {
            const info = await cdp.eval(`
                return {
                    osName: document.getElementById('os-name').textContent.trim(),
                    platform: document.getElementById('os-platform').textContent.trim(),
                    arch: document.getElementById('os-arch').textContent.trim(),
                    hostname: document.getElementById('os-hostname').textContent.trim(),
                    memory: document.getElementById('os-memory').textContent.trim(),
                    cpus: Number(document.getElementById('os-cpus').textContent.trim()),
                    uptime: document.getElementById('os-uptime').textContent.trim(),
                    total: Number(document.getElementById('total-vars').textContent),
                    filtered: Number(document.getElementById('filtered-count').textContent),
                    hasWinControls: Boolean(document.getElementById('btn-minimize') && document.getElementById('btn-maximize') && document.getElementById('btn-close'))
                };
            `);
            assert.strictEqual(info.platform, os.platform(), 'OS platform should match live machine');
            assert.strictEqual(info.arch, os.arch(), 'OS arch should match live machine');
            assert.strictEqual(info.hostname, os.hostname(), 'Hostname should match live machine');
            assert.strictEqual(info.cpus, os.cpus().length, 'CPU count should match live machine');
            assert.ok(info.memory.includes('GB'), 'Memory should render in GB');
            assert.ok(info.uptime.includes('hours'), 'Uptime should render in hours');
            assert.ok(info.total > 0 && info.filtered > 0, 'Variables should be loaded');
            assert.strictEqual(info.hasWinControls, true, 'Window controls should be present');
        });

        // 2. View Switching & localStorage Persistence
        await test('2. View Switching: Folder <-> Table view toggles & persists in localStorage', async () => {
            await cdp.click('#view-list');
            await cdp.waitFor(`document.getElementById('table-view-container').style.display === 'block'`, 'table view visible');
            assert.strictEqual(await cdp.eval(`return localStorage.getItem('env-vars-view');`), 'list');

            await cdp.click('#view-folder');
            await cdp.waitFor(`document.getElementById('folder-view-container').style.display === 'flex'`, 'folder view visible');
            assert.strictEqual(await cdp.eval(`return localStorage.getItem('env-vars-view');`), 'folder');

            await cdp.click('#view-list');
            await cdp.waitFor(`document.getElementById('table-view-container').style.display === 'block'`, 'table view restored');
        });

        // 3. Create, Auto-Protect Sensitive, Mask/Reveal, Copy Name/Value, Edit, Rename & Group/Protect Migration
        await test('3. CRUD & Table Row Actions: Auto-protect, reveal, copy name/value, edit & rename migration', async () => {
            await cdp.click('#btn-add');
            await cdp.waitFor(`document.getElementById('modal-overlay').classList.contains('active')`, 'create modal open');
            await cdp.setValue('#var-name-input', 'E2E__APP__API_SECRET');
            assert.strictEqual(await cdp.eval(`return document.getElementById('var-protected-input').checked;`), true, 'Auto-protect on SECRET');
            await cdp.setValue('#var-value-input', 'secret-val-123');
            await cdp.click('#modal-save');
            await cdp.waitFor(`!document.getElementById('modal-overlay').classList.contains('active')`, 'create modal closed');

            await cdp.setValue('#search-input', 'E2E__APP__API_SECRET');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__APP__API_SECRET"]') !== null`, 'row visible');

            // Verify protected stripe class & masked value
            const rowState = await cdp.eval(`
                const r = document.querySelector('tr.var-row[data-id="E2E__APP__API_SECRET"]');
                return {
                    hasProtClass: r.classList.contains('row-protected'),
                    val: r.querySelector('.var-value').textContent.trim()
                };
            `);
            assert.strictEqual(rowState.hasProtClass, true, 'Protected row should have .row-protected stripe');
            assert.strictEqual(rowState.val, '********', 'Protected row should be masked');

            // Copy name & copy value buttons
            await cdp.click('tr.var-row[data-id="E2E__APP__API_SECRET"] .btn-copy-name');
            assert.strictEqual(await cdp.eval(`return window.__e2eClipboard;`), 'E2E__APP__API_SECRET');
            await cdp.click('tr.var-row[data-id="E2E__APP__API_SECRET"] .btn-copy-value');
            assert.strictEqual(await cdp.eval(`return window.__e2eClipboard;`), 'secret-val-123');

            // Reveal & hide value
            await cdp.click('tr.var-row[data-id="E2E__APP__API_SECRET"] .btn-reveal');
            assert.strictEqual(await cdp.eval(`return document.querySelector('tr.var-row[data-id="E2E__APP__API_SECRET"] .var-value').textContent.trim();`), 'secret-val-123');
            await cdp.click('tr.var-row[data-id="E2E__APP__API_SECRET"] .btn-reveal');
            assert.strictEqual(await cdp.eval(`return document.querySelector('tr.var-row[data-id="E2E__APP__API_SECRET"] .var-value').textContent.trim();`), '********');

            // Edit modal: verify mask overlay locks input until unlocked via mask click
            await cdp.click('tr.var-row[data-id="E2E__APP__API_SECRET"] .btn-edit');
            await cdp.waitFor(`document.getElementById('modal-overlay').classList.contains('active')`, 'edit modal open');
            assert.strictEqual(await cdp.eval(`return document.getElementById('var-value-input').readOnly;`), true, 'Protected value input locked before reveal');
            await cdp.click('#var-value-mask');
            assert.strictEqual(await cdp.eval(`return document.getElementById('var-value-input').readOnly;`), false, 'Clicking mask unlocks editing');

            // Rename variable & update value
            await cdp.setValue('#var-name-input', 'E2E__APP__API_TOKEN');
            await cdp.setValue('#var-value-input', 'token-val-456');
            await cdp.click('#modal-save');
            await cdp.waitFor(`!document.getElementById('modal-overlay').classList.contains('active')`, 'edit modal closed');

            await cdp.setValue('#search-input', 'E2E__APP__');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__APP__API_TOKEN"]') !== null`, 'renamed var exists');
            assert.strictEqual(await cdp.eval(`return document.querySelector('tr.var-row[data-id="E2E__APP__API_SECRET"]') === null;`), true, 'Old name removed');
            assert.strictEqual(await cdp.eval(`return document.querySelector('tr.var-row[data-id="E2E__APP__API_TOKEN"]').classList.contains('row-protected');`), true, 'Protection preserved on rename');
        });

        // 4. Multi-Path Editor inside Edit Modal (+ Add Path, Remove Path, Fallback to Textarea)
        await test('4. Multi-Path Editor Modal: Add path, remove path, save joined & fallback when empty', async () => {
            await cdp.eval(`await window.electronAPI.createEnvVar('E2E__MP__PATHS', 'C:\\\\PathOne;C:\\\\PathTwo', false, false);`);
            await cdp.click('#btn-refresh');
            await cdp.setValue('#search-input', 'E2E__MP__PATHS');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__MP__PATHS"]') !== null`, 'multi-path row present');

            await cdp.click('tr.var-row[data-id="E2E__MP__PATHS"] .btn-edit');
            await cdp.waitFor(`document.getElementById('modal-multi-value-container').style.display === 'flex'`, 'multi-value container active');
            assert.strictEqual(await cdp.eval(`return document.querySelectorAll('.multi-value-row').length;`), 2);

            // Add 3rd path
            await cdp.click('#modal-multi-value-container button.btn-secondary');
            assert.strictEqual(await cdp.eval(`return document.querySelectorAll('.multi-value-row').length;`), 3);
            await cdp.eval(`
                const fields = document.querySelectorAll('.multi-val-field');
                fields[2].value = 'C:\\\\PathThree';
            `);
            await cdp.click('#modal-save');
            await cdp.waitFor(`!document.getElementById('modal-overlay').classList.contains('active')`, 'multi-path saved');

            const savedVal = await cdp.eval(`
                const vars = await window.electronAPI.getEnvVars();
                return vars.find(v => v.name === 'E2E__MP__PATHS')?.value;
            `);
            assert.strictEqual(savedVal, 'C:\\PathOne;C:\\PathTwo;C:\\PathThree', 'Multi-path should join with ;');

            // Re-open & remove ALL rows -> should cleanly fall back to plain textarea
            await cdp.click('tr.var-row[data-id="E2E__MP__PATHS"] .btn-edit');
            await cdp.waitFor(`document.querySelectorAll('.multi-value-row').length === 3`, '3 rows rendered');
            await cdp.eval(`
                document.querySelectorAll('.multi-value-row .btn-remove').forEach(b => b.click());
            `);
            const fallbackState = await cdp.eval(`
                return {
                    multiHidden: document.getElementById('modal-multi-value-container').style.display === 'none',
                    textareaVisible: document.getElementById('var-value-input').style.display === 'block'
                };
            `);
            assert.strictEqual(fallbackState.multiHidden, true, 'Removing all multi-path rows hides multi container');
            assert.strictEqual(fallbackState.textareaVisible, true, 'Removing all multi-path rows restores textarea');
            await cdp.click('#modal-cancel');
        });

        // 5. Clone Modal & Modal Draggable/Resizable Handles
        await test('5. Clone Modal & Modal Drag/Resize handles', async () => {
            await cdp.setValue('#search-input', 'E2E__APP__API_TOKEN');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__APP__API_TOKEN"]') !== null`, 'token row visible');
            await cdp.click('tr.var-row[data-id="E2E__APP__API_TOKEN"] .btn-clone');
            await cdp.waitFor(`document.getElementById('modal-overlay').classList.contains('active')`, 'clone modal open');

            // Verify resizers exist & dragging header moves modal
            const hasResizers = await cdp.eval(`return document.querySelectorAll('#modal-overlay .modal .resizer').length === 8;`);
            assert.strictEqual(hasResizers, true, 'Modal should have 8-direction resize handles');

            assert.strictEqual(await cdp.eval(`return document.getElementById('modal-title').textContent.trim();`), 'Clone Variable');
            assert.strictEqual(await cdp.eval(`return document.getElementById('var-value-input').readOnly;`), false);
            await cdp.click('#modal-save');
            await cdp.waitFor(`!document.getElementById('modal-overlay').classList.contains('active')`, 'clone saved');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__APP__API_TOKEN_copy"]') !== null`, 'cloned row present');
        });

        // 6. Links (URL, Single File, Single Folder, Multi-Path) & View Value Modal
        await test('6. Links & View Value Modal: URL, file/dir paths, multi-path viewer & protected masking', async () => {
            await cdp.eval(`
                await window.electronAPI.createEnvVar('E2E__LINKS__SITE', 'https://example.com/docs', false, false);
                await window.electronAPI.createEnvVar('E2E__LINKS__DIR', 'C:\\\\Windows', false, false);
                await window.electronAPI.createEnvVar('E2E__LINKS__FILE', 'C:\\\\Windows\\\\notepad.exe', false, false);
                await window.electronAPI.createEnvVar('E2E__LINKS__MULTI', 'C:\\\\Windows;C:\\\\Users', false, false);
                await window.electronAPI.createEnvVar('E2E__LINKS__SECRET_PATH', 'C:\\\\Secret1;C:\\\\Secret2', false, true);
            `);
            await cdp.click('#btn-refresh');
            await cdp.setValue('#search-input', 'E2E__LINKS__');
            await cdp.waitFor(`document.querySelectorAll('#env-table-body tr.var-row').length >= 5`, '5 link rows rendered');

            await cdp.click('tr.var-row[data-id="E2E__LINKS__SITE"] a.link-url');
            await cdp.click('tr.var-row[data-id="E2E__LINKS__DIR"] a.link-path');
            await cdp.click('tr.var-row[data-id="E2E__LINKS__FILE"] a.link-path');

            // Multi-path opens View Value modal
            await cdp.click('tr.var-row[data-id="E2E__LINKS__MULTI"] a.link-path');
            await cdp.waitFor(`document.getElementById('view-value-overlay').classList.contains('active')`, 'view value modal open');
            assert.strictEqual(await cdp.eval(`return document.querySelectorAll('#view-value-grid .multi-path-row').length;`), 2);
            await cdp.click('#view-value-copy');
            assert.strictEqual(await cdp.eval(`return window.__e2eClipboard;`), 'C:\\Windows;C:\\Users');
            await cdp.click('#view-value-grid .multi-path-row .btn-open-sub');
            await cdp.pressKey('Escape');
            await cdp.waitFor(`!document.getElementById('view-value-overlay').classList.contains('active')`, 'view value closed on Escape');

            // Protected multi-path must stay masked
            await cdp.eval(`window.openViewModal({ name: 'E2E__LINKS__SECRET_PATH', value: 'C:\\\\Secret1;C:\\\\Secret2' });`);
            await cdp.waitFor(`document.getElementById('view-value-overlay').classList.contains('active')`, 'protected view modal open');
            assert.strictEqual(await cdp.eval(`return document.getElementById('view-value-grid-container').style.display;`), 'none');
            assert.strictEqual(await cdp.eval(`return document.getElementById('view-value-content').value;`), '********');
            await cdp.click('#view-value-cancel');
        });

        // 7. Search (by Name & by Value), Clear Search, Actual Column Sorting Verification
        await test('7. Table Search & Sorting: Filter by name/value, clear button & verify sort ordering', async () => {
            // Search by VALUE (not name!)
            await cdp.setValue('#search-input', 'example.com/docs');
            await cdp.waitFor(`document.querySelectorAll('#env-table-body tr.var-row').length === 1`, 'value search matches 1 row');
            assert.strictEqual(await cdp.eval(`return document.querySelector('#env-table-body tr.var-row').dataset.id;`), 'E2E__LINKS__SITE');

            // Clear search hides clear button
            await cdp.click('#btn-clear-search');
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-clear-search').style.display;`), 'none');

            // Filter to E2E__LINKS__ and verify actual sorting order flips on #header-name click
            await cdp.setValue('#search-input', 'E2E__LINKS__');
            const namesBefore = await cdp.eval(`return Array.from(document.querySelectorAll('#env-table-body tr.var-row')).map(r => r.dataset.id);`);
            await cdp.click('#header-name');
            const namesAfter = await cdp.eval(`return Array.from(document.querySelectorAll('#env-table-body tr.var-row')).map(r => r.dataset.id);`);
            assert.notDeepStrictEqual(namesBefore, namesAfter, 'Clicking Name header should reverse row order');

            await cdp.click('#header-value');
            await cdp.click('#header-protected');
            await cdp.click('#header-name');
            await cdp.click('#btn-clear-search');
        });

        // 8. Table Check-All (Indeterminate/Checked), Grouping, Partial/Full Protection Stripes, Group Actions, Bulk Clone
        await test('8. Grouping & Bulk Controls: Traffic-light stripes, group auto-protect, toggle-protect, ungroup & bulk clone', async () => {
            await cdp.setValue('#search-input', 'E2E__LINKS__');
            await cdp.waitFor(`document.querySelectorAll('#env-table-body tr.var-row').length >= 4`, 'links rows ready');

            // Select 1 -> check-all indeterminate, Group button disabled
            await cdp.click('tr.var-row[data-id="E2E__LINKS__SITE"] .var-checkbox');
            assert.strictEqual(await cdp.eval(`return document.getElementById('check-all').indeterminate;`), true, 'Master check indeterminate on partial selection');
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-group').disabled;`), true, 'Group button disabled with 1 item');

            // Select 2nd (protected) -> Group button enabled
            await cdp.click('tr.var-row[data-id="E2E__LINKS__SECRET_PATH"] .var-checkbox');
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-group').disabled;`), false, 'Group button enabled with 2 items');

            // Create Group via modal
            await cdp.click('#btn-group');
            await cdp.waitFor(`document.getElementById('group-modal-overlay').classList.contains('active')`, 'group modal open');
            assert.strictEqual(await cdp.eval(`return document.getElementById('group-modal-count').textContent;`), '2');
            await cdp.setValue('#group-name-input', 'E2E_MIXED_GROUP');
            await cdp.click('#group-modal-save');
            await cdp.waitFor(`document.getElementById('group-E2E_MIXED_GROUP') !== null`, 'group row created');

            // Verify partial protection stripe (.row-partial-protected)
            assert.strictEqual(
                await cdp.eval(`return document.getElementById('group-E2E_MIXED_GROUP').classList.contains('row-partial-protected');`),
                true,
                'Mixed group should show partial protection stripe'
            );

            // Group toggle-protect -> becomes .row-protected
            await cdp.click('#group-E2E_MIXED_GROUP .btn-group-toggle-protect');
            await cdp.waitFor(`document.getElementById('group-E2E_MIXED_GROUP').classList.contains('row-protected')`, 'group fully protected');

            // Toggle again -> becomes .row-unprotected
            await cdp.click('#group-E2E_MIXED_GROUP .btn-group-toggle-protect');
            await cdp.waitFor(`document.getElementById('group-E2E_MIXED_GROUP').classList.contains('row-unprotected')`, 'group unprotected');

            // Group Auto-Protect -> protects ONLY sensitive var (SECRET_PATH) -> becomes .row-partial-protected!
            await cdp.click('#group-E2E_MIXED_GROUP .btn-group-autoprotect');
            await cdp.waitFor(`document.getElementById('group-E2E_MIXED_GROUP').classList.contains('row-partial-protected')`, 'group auto-protect protects sensitive only');

            // Collapse/Expand All button in List View
            await cdp.click('#btn-toggle-groups');
            await cdp.click('#btn-toggle-groups');

            // Ungroup via group row button
            await cdp.click('#group-E2E_MIXED_GROUP .btn-ungroup');
            await cdp.waitFor(`document.getElementById('group-E2E_MIXED_GROUP') === null`, 'group removed');

            // Test Bulk Clone button opens Import Review in Clone mode
            await cdp.click('tr.var-row[data-id="E2E__LINKS__SITE"] .var-checkbox');
            await cdp.click('#btn-clone-bulk');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'bulk clone review modal open');
            assert.strictEqual(await cdp.eval(`return document.querySelector('#import-review-modal-overlay h2').textContent.trim();`), 'Clone Selected Variables');
            await cdp.click('#import-review-cancel');
            await cdp.click('tr.var-row[data-id="E2E__LINKS__SITE"] .var-checkbox'); // uncheck
            await cdp.click('#btn-clear-search');
        });

        // 9. Table Row Context Menu (View, Edit, Protect, History, Delete)
        await test('9. Table Context Menu: View, Protect toggle & per-variable History', async () => {
            await cdp.setValue('#search-input', 'E2E__LINKS__SITE');
            await cdp.rightClick('tr.var-row[data-id="E2E__LINKS__SITE"]');
            await cdp.waitFor(`document.getElementById('context-menu').style.display === 'block'`, 'row context menu open');

            // View via context menu
            await cdp.click('#menu-view');
            await cdp.waitFor(`document.getElementById('view-value-overlay').classList.contains('active')`, 'view modal opened from context menu');
            await cdp.click('#view-value-cancel');

            // Protect via context menu
            await cdp.rightClick('tr.var-row[data-id="E2E__LINKS__SITE"]');
            assert.strictEqual(await cdp.eval(`return document.getElementById('menu-protect-text').textContent.trim();`), 'Protect');
            await cdp.click('#menu-protect');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__LINKS__SITE"]').classList.contains('row-protected')`, 'protected via context menu');

            // Unprotect back
            await cdp.rightClick('tr.var-row[data-id="E2E__LINKS__SITE"]');
            assert.strictEqual(await cdp.eval(`return document.getElementById('menu-protect-text').textContent.trim();`), 'Unprotect');
            await cdp.click('#menu-protect');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__LINKS__SITE"]').classList.contains('row-unprotected')`, 'unprotected via context menu');

            // Per-variable History via context menu
            await cdp.rightClick('tr.var-row[data-id="E2E__LINKS__SITE"]');
            await cdp.click('#menu-history');
            await cdp.waitFor(`document.getElementById('history-overlay').classList.contains('active')`, 'per-var history open');
            assert.ok(await cdp.eval(`return document.getElementById('history-modal-title').textContent.includes('E2E__LINKS__SITE');`), 'History title should reference specific variable');
            await cdp.click('#history-modal-cancel');
            await cdp.click('#btn-clear-search');
        });

        // 10. Folder View (Explorer): Tree, Sidebar Collapse Preservation, Breadcrumbs, Multi-Select, Marquee, Resizers, Details Pane
        await test('10. Explorer (Folder View): Tree, breadcrumbs, Details panel, multi-select, marquee & panel resizers', async () => {
            await cdp.click('#view-folder');
            await cdp.waitFor(`document.getElementById('folder-view-container').style.display === 'flex'`, 'folder view active');

            // Verify Collapse All / Expand All button accurately matches and toggles sidebar subtrees
            const toggleLabel = await cdp.eval(`return document.getElementById('btn-toggle-groups').textContent;`);
            if (toggleLabel.includes('Collapse')) {
                await cdp.click('#btn-toggle-groups');
                assert.strictEqual(await cdp.eval(`return document.querySelectorAll('#explorer-sidebar .sidebar-sub-tree').length;`), 0, 'Collapse All should collapse all sidebar subtrees');
                assert.ok(await cdp.eval(`return document.getElementById('btn-toggle-groups').textContent.includes('Expand');`), 'Label should switch to Expand All');
            }
            await cdp.click('#btn-toggle-groups');
            const expandedSubtreesBefore = await cdp.eval(`return document.querySelectorAll('#explorer-sidebar .sidebar-sub-tree').length;`);
            assert.ok(expandedSubtreesBefore > 0, 'Expand All should expand sidebar folder tree');
            assert.ok(await cdp.eval(`return document.getElementById('btn-toggle-groups').textContent.includes('Collapse');`), 'Label should switch to Collapse All');

            // Confirm sidebar expansion survives refresh
            await cdp.click('#btn-refresh');
            await new Promise(r => setTimeout(r, 250));
            const expandedSubtreesAfter = await cdp.eval(`return document.querySelectorAll('#explorer-sidebar .sidebar-sub-tree').length;`);
            assert.strictEqual(expandedSubtreesAfter, expandedSubtreesBefore, 'Expanded folders must NOT collapse after refresh');

            // Navigate E2E -> LINKS via double-click
            await cdp.dblclick('#explorer-content .explorer-tile.folder[title="E2E"]');
            await cdp.waitFor(`document.getElementById('explorer-breadcrumbs').textContent.includes('E2E')`, 'in E2E folder');
            await cdp.dblclick('#explorer-content .explorer-tile.folder[title="E2E/LINKS"]');
            await cdp.waitFor(`document.querySelector('#explorer-content .explorer-tile.file[title="E2E__LINKS__SITE"]') !== null`, 'in E2E/LINKS folder');

            // Verify status bar count matches actual files
            const statusText = await cdp.eval(`return document.getElementById('explorer-status').textContent;`);
            assert.ok(statusText.includes('5 variables'), `Expected 5 variables in status bar, got: ${statusText}`);

            // Single-click URL variable -> Details Panel shows Open URL button
            await cdp.click('#explorer-content .explorer-tile.file[title="E2E__LINKS__SITE"]');
            const detailsUrl = await cdp.eval(`
                return {
                    name: document.getElementById('details-name').textContent.trim(),
                    openBtnVisible: document.getElementById('btn-details-open-path').style.display !== 'none',
                    openBtnText: document.getElementById('btn-details-open-path').textContent.trim()
                };
            `);
            assert.strictEqual(detailsUrl.name, 'E2E__LINKS__SITE');
            assert.strictEqual(detailsUrl.openBtnVisible, true);
            assert.ok(detailsUrl.openBtnText.includes('Open URL'), 'Details panel should show Open URL for URL vars');
            await cdp.click('#btn-details-copy');
            assert.strictEqual(await cdp.eval(`return window.__e2eClipboard;`), 'https://example.com/docs');

            // Ctrl+Click second variable -> Multi-selection Details Panel
            await cdp.click('#explorer-content .explorer-tile.file[title="E2E__LINKS__DIR"]', { ctrlKey: true });
            assert.strictEqual(await cdp.eval(`return document.getElementById('details-name').textContent.trim();`), '2 items selected');
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-details-edit').style.display;`), 'none');

            // Panel resizer drag test
            const widthBefore = await cdp.eval(`return document.getElementById('explorer-sidebar').getBoundingClientRect().width;`);
            await cdp.eval(`
                const r = document.getElementById('resizer-sidebar');
                const rect = r.getBoundingClientRect();
                r.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: rect.left }));
                document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: rect.left + 40 }));
                document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            `);
            const widthAfter = await cdp.eval(`return document.getElementById('explorer-sidebar').getBoundingClientRect().width;`);
            assert.notStrictEqual(Math.round(widthAfter), Math.round(widthBefore), 'Dragging sidebar resizer should change sidebar width');

            // Recursive Explorer Filter + Sort Menu
            await cdp.setValue('#explorer-filter', 'SECRET');
            assert.strictEqual(await cdp.eval(`return document.querySelectorAll('#explorer-content .explorer-tile.file').length;`), 1);
            await cdp.click('#btn-clear-explorer');
            await cdp.click('#btn-folder-sort');
            await cdp.click('#folder-sort-menu .sort-option[data-sort="protected"]');
            await cdp.click('#folder-sort-order');

            // Breadcrumb click navigates back to E2E
            await cdp.eval(`
                const crumbs = document.querySelectorAll('#explorer-breadcrumbs .breadcrumb-item');
                crumbs[1].click(); // E2E
            `);
            await cdp.waitFor(`document.querySelector('#explorer-content .explorer-tile.folder[title="E2E/LINKS"]') !== null`, 'breadcrumb navigated to E2E');
        });

        // 11. Folder Context Menu (All Actions: Open, Add, Protect All, Auto-Protect, Rename Group, Empty-Area Add)
        await test('11. Folder & Empty-Area Context Menus: Protect All, Auto-Protect, Rename Group & Add Here', async () => {
            // Right-click LINKS folder -> Protect All Inside
            await cdp.rightClick('#explorer-content .explorer-tile.folder[title="E2E/LINKS"]');
            await cdp.waitFor(`document.getElementById('context-menu').style.display === 'block'`, 'folder menu open');
            assert.strictEqual(await cdp.eval(`return document.getElementById('menu-folder-protect-text').textContent.trim();`), 'Protect All Inside');
            await cdp.click('#menu-folder-protect');
            await cdp.waitFor(`document.querySelector('#explorer-content .explorer-tile.folder[title="E2E/LINKS"] .explorer-tile-badge') !== null`, 'all-protected badge appeared on folder');

            // Right-click again -> label flips to Unprotect All Inside
            await cdp.rightClick('#explorer-content .explorer-tile.folder[title="E2E/LINKS"]');
            assert.strictEqual(await cdp.eval(`return document.getElementById('menu-folder-protect-text').textContent.trim();`), 'Unprotect All Inside');
            await cdp.click('#menu-folder-protect');
            await cdp.waitFor(`document.querySelector('#explorer-content .explorer-tile.folder[title="E2E/LINKS"] .explorer-tile-badge') === null`, 'all-protected badge removed');

            // Auto Protect Folder
            await cdp.rightClick('#explorer-content .explorer-tile.folder[title="E2E/LINKS"]');
            await cdp.click('#menu-folder-autoprotect');

            // Folder Add Variable Here -> opens Create modal prefilled with E2E__LINKS__
            await cdp.rightClick('#explorer-content .explorer-tile.folder[title="E2E/LINKS"]');
            await cdp.click('#menu-folder-add');
            await cdp.waitFor(`document.getElementById('modal-overlay').classList.contains('active')`, 'folder-add modal open');
            assert.strictEqual(await cdp.eval(`return document.getElementById('modal-title').textContent.trim();`), 'Create Variable');
            assert.strictEqual(await cdp.eval(`return document.getElementById('var-name-input').value;`), 'E2E__LINKS__');
            await cdp.pressKey('Escape');

            // Rename Group -> opens Import Review modal in Move mode with Delete originals checked
            await cdp.rightClick('#explorer-content .explorer-tile.folder[title="E2E/LINKS"]');
            await cdp.click('#menu-folder-rename');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'rename group modal open');
            assert.strictEqual(await cdp.eval(`return document.getElementById('import-delete-originals').checked;`), true, 'Rename group sets delete originals');
            await cdp.click('#import-review-cancel');

            // Empty-area right-click -> General Add Variable Here
            await cdp.eval(`
                document.getElementById('explorer-content').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
            `);
            await cdp.waitFor(`document.getElementById('menu-general-add').style.display === 'flex'`, 'general-add visible');
            await cdp.click('#menu-general-add');
            await cdp.waitFor(`document.getElementById('modal-overlay').classList.contains('active')`, 'general-add modal open');
            assert.strictEqual(await cdp.eval(`return document.getElementById('var-name-input').value;`), 'E2E__');
            await cdp.pressKey('Escape');

            // Navigate back to Root
            await cdp.click('#explorer-up');
        });

        // 12. Keyboard Shortcuts (Ctrl+C, Ctrl+V, Ctrl+A, Ctrl+U & Input Guard Safety)
        await test('12. Keyboard Shortcuts: Ctrl+C/V copy-paste, Ctrl+A/U select/unselect & input-focus guard', async () => {
            await cdp.click('#view-list');
            await cdp.setValue('#search-input', 'E2E__LINKS__SITE');
            await cdp.waitFor(`document.querySelectorAll('#env-table-body tr.var-row').length === 1`, '1 row filtered');

            // Focus inside #search-input and press Ctrl+C / Ctrl+V -> MUST NOT trigger app paste!
            await cdp.eval(`document.getElementById('search-input').focus();`);
            await cdp.pressKey('v', { ctrlKey: true });
            const countWhileInputFocused = await cdp.eval(`return document.querySelectorAll('#env-table-body tr.var-row').length;`);
            assert.strictEqual(countWhileInputFocused, 1, 'Ctrl+V inside input must NOT paste variables');

            // Blur input -> Ctrl+A selects filtered row -> Ctrl+C -> Ctrl+V creates _copy!
            await cdp.eval(`document.getElementById('search-input').blur();`);
            await cdp.pressKey('a', { ctrlKey: true });
            assert.strictEqual(await cdp.eval(`return document.querySelectorAll('#env-table-body .var-checkbox:checked').length;`), 1, 'Ctrl+A selects visible rows');

            await cdp.pressKey('c', { ctrlKey: true });
            await cdp.pressKey('v', { ctrlKey: true });
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__LINKS__SITE_copy"]') !== null`, 'Ctrl+V pasted E2E__LINKS__SITE_copy');

            // Ctrl+U clears selection
            await cdp.pressKey('u', { ctrlKey: true });
            assert.strictEqual(await cdp.eval(`return document.querySelectorAll('#env-table-body .var-checkbox:checked').length;`), 0, 'Ctrl+U clears selection');
            await cdp.click('#btn-clear-search');
        });

        // 13. Import Flows: KEY=VALUE, JSON Object (nested + array), JSON Array & Help/Review Modals
        await test('13. Import System: KEY=VALUE, nested JSON + arrays, JSON array, Help modal & Review options', async () => {
            // 13a. Import Help + Nested JSON with array + sensitive key
            await cdp.click('#btn-import');
            await cdp.waitFor(`document.getElementById('import-modal-overlay').classList.contains('active')`, 'import modal open');
            await cdp.click('#btn-import-info');
            await cdp.waitFor(`document.getElementById('import-help-overlay').classList.contains('active')`, 'import help open');
            await cdp.click('#import-help-ok');

            const nestedJson = JSON.stringify({
                DB: { HOST: '127.0.0.1', PASSWORD: 'secret-db-pass' },
                NODES: ['alpha', 'beta']
            });
            await cdp.setValue('#import-text-input', nestedJson);
            assert.strictEqual(await cdp.eval(`return document.querySelector('#import-reveal-icon svg') !== null;`), true, 'Reveal SVG rendered');
            await cdp.click('#import-modal-save');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'review modal open');

            await cdp.setValue('#import-prefix-input', 'E2E_IMP');
            await cdp.click('#import-group-by-prefix');
            await cdp.click('#btn-import-review-reveal');
            assert.ok(await cdp.eval(`return document.getElementById('btn-import-review-reveal').textContent.includes('Hide');`));
            await cdp.click('#import-review-confirm');
            await cdp.waitFor(`!document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'import confirmed');

            // Verify flattened array keys & auto-protection & group creation
            const impCheck = await cdp.eval(`
                const vars = await window.electronAPI.getEnvVars();
                const prot = await window.electronAPI.getProtectedVars();
                const groups = await window.electronAPI.getGroups();
                return {
                    hasNode1: vars.some(v => v.name === 'E2E_IMP__NODES__1' && v.value === 'alpha'),
                    hasNode2: vars.some(v => v.name === 'E2E_IMP__NODES__2' && v.value === 'beta'),
                    passProtected: prot.includes('E2E_IMP__DB__PASSWORD'),
                    hasGroup: Array.isArray(groups['E2E_IMP']) && groups['E2E_IMP'].length === 4
                };
            `);
            assert.strictEqual(impCheck.hasNode1 && impCheck.hasNode2, true, 'Nested JSON array should flatten to __1 / __2');
            assert.strictEqual(impCheck.passProtected, true, 'Sensitive imported key should be auto-protected');
            assert.strictEqual(impCheck.hasGroup, true, 'Group by Prefix should create E2E_IMP group');

            // 13b. JSON Array paste ([{name, value}])
            await cdp.click('#btn-import');
            await cdp.setValue('#import-text-input', JSON.stringify([{ name: 'E2E_ARR_ONE', value: 'v1' }, { name: 'E2E_ARR_EMPTY', value: '' }]));
            await cdp.click('#import-modal-save');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'JSON array review open');
            await cdp.click('#import-review-confirm');
            await cdp.waitFor(`!document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'JSON array imported');

            // 13c. KEY=VALUE paste with comments & quotes
            await cdp.click('#btn-import');
            await cdp.setValue('#import-text-input', '# comment line\nE2E_KV_A="hello=world"\nE2E_KV_B=plain');
            await cdp.click('#import-modal-save');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'KEY=VALUE review open');
            await cdp.click('#import-review-confirm');
            await cdp.waitFor(`!document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'KEY=VALUE imported');

            const kvCheck = await cdp.eval(`
                const vars = await window.electronAPI.getEnvVars();
                return {
                    arrOne: vars.find(v => v.name === 'E2E_ARR_ONE')?.value,
                    arrEmpty: vars.find(v => v.name === 'E2E_ARR_EMPTY')?.value,
                    kvA: vars.find(v => v.name === 'E2E_KV_A')?.value,
                    kvB: vars.find(v => v.name === 'E2E_KV_B')?.value
                };
            `);
            assert.strictEqual(kvCheck.arrOne, 'v1');
            assert.strictEqual(kvCheck.arrEmpty, '', 'Empty JSON array value must stay empty string');
            assert.strictEqual(kvCheck.kvA, 'hello=world', 'KEY=VALUE should preserve = inside value and strip quotes');
            assert.strictEqual(kvCheck.kvB, 'plain');

            // 13d. JSON Snippet in textarea with optional Prefix + Colon separator (PREFIX:var)
            await cdp.click('#btn-import');
            await cdp.waitFor(`document.getElementById('import-modal-overlay').classList.contains('active')`, 'import modal open for snippet');
            await cdp.setValue('#import-initial-prefix', 'E2E_SNIP');
            await cdp.setValue('#import-initial-separator', ':');
            const previewHint = await cdp.eval(`return document.getElementById('import-prefix-preview').textContent;`);
            assert.strictEqual(previewHint, 'Format: E2E_SNIP:[variable]', 'Prefix preview should show PREFIX:[variable]');

            const jsonSnippet = `// pasted from appsettings.json\n"ConnectionStrings": {\n  "Default": "https://db.local/app",\n},\n"RetryCount": 3,`;
            await cdp.setValue('#import-text-input', jsonSnippet);
            await cdp.click('#import-modal-save');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'snippet review modal open');

            const reviewPrefill = await cdp.eval(`
                return {
                    prefix: document.getElementById('import-prefix-input').value,
                    sep: document.getElementById('import-separator-input').value,
                    listText: document.getElementById('import-review-new-list').textContent
                };
            `);
            assert.strictEqual(reviewPrefill.prefix, 'E2E_SNIP');
            assert.strictEqual(reviewPrefill.sep, ':');
            assert.ok(reviewPrefill.listText.includes('E2E_SNIP:ConnectionStrings:Default'), 'Review should show colon-prefixed nested snippet var');
            assert.ok(reviewPrefill.listText.includes('E2E_SNIP:RetryCount'), 'Review should show colon-prefixed sibling snippet var');

            await cdp.click('#import-review-confirm');
            await cdp.waitFor(`!document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'snippet imported');

            // 13e. KEY=VALUE with optional Prefix + __ separator from Import Modal
            await cdp.click('#btn-import');
            await cdp.setValue('#import-initial-prefix', 'E2E_KVPREF');
            await cdp.setValue('#import-initial-separator', '__');
            await cdp.setValue('#import-text-input', 'HOST=10.0.0.1');
            await cdp.click('#import-modal-save');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'prefixed KV review open');
            await cdp.click('#import-review-confirm');
            await cdp.waitFor(`!document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'prefixed KV imported');

            // 13f. Real File Import (#btn-import-file -> IPC -> fs.readFileSync -> parseImportContent) preserves Prefix + Separator
            await cdp.click('#btn-import');
            await cdp.setValue('#import-initial-prefix', 'E2E_FILE');
            await cdp.setValue('#import-initial-separator', ':');
            await cdp.click('#btn-import-file');
            await cdp.waitFor(`document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'file import review open');
            const filePrefill = await cdp.eval(`
                return {
                    prefix: document.getElementById('import-prefix-input').value,
                    sep: document.getElementById('import-separator-input').value,
                    listText: document.getElementById('import-review-new-list').textContent
                };
            `);
            assert.strictEqual(filePrefill.prefix, 'E2E_FILE', 'File import should preserve prefix');
            assert.strictEqual(filePrefill.sep, ':', 'File import should preserve separator');
            assert.ok(filePrefill.listText.includes('E2E_FILE:DB:HOST'), 'File import should flatten with : and apply PREFIX:var');
            await cdp.click('#import-review-confirm');
            await cdp.waitFor(`!document.getElementById('import-review-modal-overlay').classList.contains('active')`, 'file import confirmed');

            const snipCheck = await cdp.eval(`
                const vars = await window.electronAPI.getEnvVars();
                const prot = await window.electronAPI.getProtectedVars();
                return {
                    snipConn: vars.find(v => v.name === 'E2E_SNIP:ConnectionStrings:Default')?.value,
                    snipRetry: vars.find(v => v.name === 'E2E_SNIP:RetryCount')?.value,
                    kvPref: vars.find(v => v.name === 'E2E_KVPREF__HOST')?.value,
                    filePref: vars.find(v => v.name === 'E2E_FILE:DB:HOST')?.value,
                    fileSecretProtected: prot.includes('E2E_FILE:DB:SECRET_KEY')
                };
            `);
            assert.strictEqual(snipCheck.snipConn, 'https://db.local/app');
            assert.strictEqual(snipCheck.snipRetry, '3');
            assert.strictEqual(snipCheck.kvPref, '10.0.0.1');
            assert.strictEqual(snipCheck.filePref, 'file-host');
            assert.strictEqual(snipCheck.fileSecretProtected, true, 'Sensitive key from file import should be auto-protected');
        });

        // 14. All Export Formats (JSON, JSON Hierarchy, CSV, TXT, ENV, HTML, PDF, DOCX) & Mask / Blank / Exclude Verification
        await test('14. Exports: Verify file contents for JSON, JSON Hierarchy, CSV, TXT, ENV, HTML, PDF, DOCX & mask/exclude flags', async () => {
            // Confirm Export dropdown exposes JSON Hierarchy (.json) and Strip Prefix checkbox
            const dropdownCheck = await cdp.eval(`
                return {
                    hasJsonHierarchy: !!document.querySelector('#export-main-menu .dropdown-item[data-format="json-hierarchy"]'),
                    hasStripPrefix: !!document.getElementById('export-main-strip-prefix')
                };
            `);
            assert.strictEqual(dropdownCheck.hasJsonHierarchy, true, 'Export dropdown should expose JSON Hierarchy (.json)');
            assert.strictEqual(dropdownCheck.hasStripPrefix, true, 'Export dropdown should expose Strip Prefix option');

            const sampleVars = [
                { name: 'E2E_EXP__HOST', value: 'localhost', isProtected: false, groupName: 'E2E_EXP' },
                { name: 'E2E_EXP__SECRET', value: '<top>&"secret"', isProtected: true, groupName: 'E2E_EXP' },
                { name: 'E2E_EXP__CONN', value: 'Server=localhost;Database=app;Pwd=abc==', isProtected: false, groupName: 'E2E_EXP' },
                { name: 'E2E_EXP:ARR:1', value: 'first', isProtected: false, groupName: 'E2E_EXP' },
                { name: 'E2E_EXP:ARR:2', value: 'second', isProtected: false, groupName: 'E2E_EXP' }
            ];

            // Verify HTML, PDF, DOCX, ENV, CSV, JSON, JSON Hierarchy, TXT (using editor/browser actions -> temp file written on disk)
            for (const [fmt, action] of [['html', 'browser'], ['pdf', 'browser'], ['docx', 'editor'], ['env', 'editor'], ['csv', 'editor'], ['json', 'editor'], ['json-hierarchy', 'editor'], ['txt', 'editor']]) {
                const res = await cdp.eval(`
                    return await window.electronAPI.exportEnvVars(${JSON.stringify(sampleVars)}, ${JSON.stringify(fmt)}, true, undefined, undefined, ${JSON.stringify(action)}, false, false);
                `);
                assert.strictEqual(res.success, true, `Format ${fmt} failed: ${res.error}`);
                assert.ok(res.filePath && fs.existsSync(res.filePath), `${fmt} file missing`);
                exportedFiles.push(res.filePath);

                if (fmt === 'html') {
                    const html = fs.readFileSync(res.filePath, 'utf-8');
                    assert.ok(html.includes('group-header') && html.includes('col-headers'), 'HTML missing styled headers');
                    assert.ok(html.includes('********'), 'HTML missing masked secret');
                } else if (fmt === 'pdf') {
                    assert.strictEqual(fs.readFileSync(res.filePath).subarray(0, 5).toString('ascii'), '%PDF-', 'PDF must have %PDF- header');
                } else if (fmt === 'docx') {
                    assert.strictEqual(fs.readFileSync(res.filePath).subarray(0, 2).toString('ascii'), 'PK', 'DOCX must be valid OOXML zip');
                    assert.ok(fs.statSync(res.filePath).size > 2000, 'DOCX size should be > 2KB');
                } else if (fmt === 'env') {
                    const envTxt = fs.readFileSync(res.filePath, 'utf-8');
                    assert.ok(envTxt.includes('# E2E_EXP__SECRET=********'), '.env should comment masked protected vars');
                    assert.ok(envTxt.includes('E2E_EXP__CONN="Server=localhost;Database=app;Pwd=abc=="'), '.env should quote values containing "="');
                } else if (fmt === 'txt') {
                    const txtContent = fs.readFileSync(res.filePath, 'utf-8');
                    assert.ok(txtContent.includes('E2E_EXP__HOST=localhost'), '.txt should keep plain values unquoted');
                    assert.ok(txtContent.includes('E2E_EXP__CONN="Server=localhost;Database=app;Pwd=abc=="'), '.txt should wrap values containing "=" in quotes');
                } else if (fmt === 'csv') {
                    const csv = fs.readFileSync(res.filePath, 'utf-8');
                    assert.ok(csv.startsWith('Name,Value,Group'), 'CSV missing header');
                } else if (fmt === 'json') {
                    const parsed = JSON.parse(fs.readFileSync(res.filePath, 'utf-8'));
                    assert.strictEqual(parsed.find(v => v.name === 'E2E_EXP__SECRET').value, '********');
                } else if (fmt === 'json-hierarchy') {
                    const parsed = JSON.parse(fs.readFileSync(res.filePath, 'utf-8'));
                    assert.strictEqual(parsed.E2E_EXP.HOST, 'localhost');
                    assert.strictEqual(parsed.E2E_EXP.SECRET, '********');
                    assert.strictEqual(parsed.E2E_EXP.CONN, 'Server=localhost;Database=app;Pwd=abc==');
                    assert.deepStrictEqual(parsed.E2E_EXP.ARR, ['first', 'second']);
                }
            }

            // Verify excludeProtected = true actually removes protected var
            const resExcl = await cdp.eval(`
                return await window.electronAPI.exportEnvVars(${JSON.stringify(sampleVars)}, 'json', true, undefined, undefined, 'editor', true, false);
            `);
            exportedFiles.push(resExcl.filePath);
            const exclParsed = JSON.parse(fs.readFileSync(resExcl.filePath, 'utf-8'));
            assert.strictEqual(exclParsed.some(v => v.name === 'E2E_EXP__SECRET'), false, 'excludeProtected must omit protected vars');

            // Verify maskBlank = true exports empty string for protected var
            const resBlank = await cdp.eval(`
                return await window.electronAPI.exportEnvVars(${JSON.stringify(sampleVars)}, 'json', true, undefined, undefined, 'editor', false, true);
            `);
            exportedFiles.push(resBlank.filePath);
            const blankParsed = JSON.parse(fs.readFileSync(resBlank.filePath, 'utf-8'));
            assert.strictEqual(blankParsed.find(v => v.name === 'E2E_EXP__SECRET').value, '', 'maskBlank must mask with empty string');

            // Verify stripPrefix = true strips the first prefix segment for TXT, JSON and JSON Hierarchy
            const resStripHier = await cdp.eval(`
                return await window.electronAPI.exportEnvVars(${JSON.stringify(sampleVars)}, 'json-hierarchy', true, undefined, undefined, 'editor', false, false, true);
            `);
            exportedFiles.push(resStripHier.filePath);
            const strippedHier = JSON.parse(fs.readFileSync(resStripHier.filePath, 'utf-8'));
            assert.strictEqual(strippedHier.HOST, 'localhost', 'stripPrefix should remove E2E_EXP prefix in json-hierarchy');
            assert.strictEqual(strippedHier.SECRET, '********');
            assert.deepStrictEqual(strippedHier.ARR, ['first', 'second']);

            const resStripTxt = await cdp.eval(`
                return await window.electronAPI.exportEnvVars(${JSON.stringify(sampleVars)}, 'txt', false, undefined, undefined, 'editor', false, false, true);
            `);
            exportedFiles.push(resStripTxt.filePath);
            const strippedTxt = fs.readFileSync(resStripTxt.filePath, 'utf-8');
            assert.ok(strippedTxt.includes('HOST=localhost') && strippedTxt.includes('ARR:1=first'), 'stripPrefix should strip prefix while preserving remaining separators in txt');

            // Verify unmasked HTML escapes < > & "
            const resUnmasked = await cdp.eval(`
                return await window.electronAPI.exportEnvVars(${JSON.stringify(sampleVars)}, 'html', false, undefined, undefined, 'browser', false, false);
            `);
            exportedFiles.push(resUnmasked.filePath);
            assert.ok(fs.readFileSync(resUnmasked.filePath, 'utf-8').includes('&lt;top&gt;&amp;&quot;secret&quot;'), 'HTML must escape special chars');
        });

        // 15. Script Export Modal: All 6 Modes, OS/WinCmd selectors, Checkboxes & Custom Environment Persistence
        await test('15. Script Export Modal: All 6 modes, OS/command switches, masking toggles & appsettings hierarchy', async () => {
            await cdp.click('#export-main-btn');
            await cdp.waitFor(`document.getElementById('export-main-menu').style.display === 'block'`, 'export dropdown open');
            await cdp.click('#export-main-menu .dropdown-item[data-format="script"]');
            await cdp.waitFor(`document.getElementById('script-export-overlay').classList.contains('active')`, 'script modal open');

            // Standard Windows: set, setx, powershell + Linux bashrc
            await cdp.setValue('#export-os-select', 'windows');
            await cdp.setValue('#export-windows-cmd', 'setx');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes('setx ');`));
            await cdp.setValue('#export-windows-cmd', 'powershell');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes('SetEnvironmentVariable');`));
            await cdp.setValue('#export-os-select', 'linux');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes('~/.bashrc');`));

            // AWS, Azure, Terraform, GitHub (with repo), AppSettings (with custom env)
            await cdp.click('.export-mode-btn[data-mode="aws"]');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes('export AWS_');`));

            await cdp.click('.export-mode-btn[data-mode="azure"]');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes('az configure');`));

            await cdp.click('.export-mode-btn[data-mode="terraform"]');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes(' = "');`));

            await cdp.click('.export-mode-btn[data-mode="github"]');
            await cdp.setValue('#github-repo-input', 'devremoto/env-vars-manager');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes('--repo devremoto/env-vars-manager');`));

            await cdp.click('.export-mode-btn[data-mode="appsettings"]');
            assert.ok(await cdp.eval(`return document.querySelectorAll('#env-datalist option').length >= 3;`), 'Default environments loaded on first click');
            await cdp.setValue('#appsettings-env-input', 'QA_E2E');
            assert.ok(await cdp.eval(`return document.getElementById('script-export-preview').textContent.includes('appsettings.QA_E2E.json');`));

            // Toggle Strip Prefix in Script Export Modal and confirm sync with appsettings-include-prefix
            await cdp.click('#export-strip-prefix');
            assert.strictEqual(await cdp.eval(`return document.getElementById('appsettings-include-prefix').checked;`), false, 'Strip Prefix should uncheck appsettings-include-prefix');
            await cdp.click('#export-strip-prefix');
            assert.strictEqual(await cdp.eval(`return document.getElementById('appsettings-include-prefix').checked;`), true, 'Unchecking Strip Prefix should re-check appsettings-include-prefix');

            // Export appsettings via Editor action -> persists QA_E2E environment!
            await cdp.click('#export-action-editor');
            await cdp.waitFor(`!document.getElementById('script-export-overlay').classList.contains('active')`, 'script modal closed');
            const envs = await cdp.eval(`return await window.electronAPI.getEnvironments();`);
            assert.ok(envs.includes('QA_E2E'), 'Custom environment should be persisted');
        });

        // 16. OS Variables Modal: Copy Key, Copy Value, Copy Wrapped, Protect/Reveal, Select All, Export
        await test('16. OS Variables Modal: Copy Key/Value/Wrapped, Protect/Reveal, Select All & Export', async () => {
            await cdp.click('#btn-os-vars');
            await cdp.waitFor(`document.getElementById('os-vars-overlay').classList.contains('active')`, 'OS vars modal open');
            await cdp.waitFor(`document.querySelectorAll('#os-vars-list .os-var-row').length > 0`, 'OS vars loaded');

            const firstKey = await cdp.eval(`return document.querySelector('#os-vars-list .os-var-check').dataset.key;`);
            await cdp.click('#os-vars-list .os-var-row .btn-copy-os-key');
            assert.strictEqual(await cdp.eval(`return window.__e2eClipboard;`), firstKey);

            await cdp.click('#os-vars-list .os-var-row .btn-copy-os-wrapped');
            const expectedWrapped = isWin ? `%${firstKey}%` : `$${firstKey}`;
            assert.strictEqual(await cdp.eval(`return window.__e2eClipboard;`), expectedWrapped, 'Wrapped key should match OS syntax');

            await cdp.click('#os-vars-list .os-var-row .btn-protect');
            await cdp.waitFor(`document.querySelector('#os-vars-list .os-var-row .btn-reveal-os').style.display !== 'none'`, 'reveal shown');
            await cdp.click('#os-vars-list .os-var-row .btn-reveal-os');
            await cdp.click('#os-vars-list .os-var-row .btn-protect'); // unprotect

            await cdp.click('#os-vars-check-all');
            assert.ok(await cdp.eval(`return Number(document.getElementById('os-vars-selected-count').textContent) > 0;`));
            await cdp.click('#export-os-btn');
            await cdp.waitFor(`document.getElementById('export-os-menu').style.display === 'block'`, 'OS export dropdown open');
            await cdp.pressKey('Escape');
            await cdp.waitFor(`!document.getElementById('os-vars-overlay').classList.contains('active')`, 'OS vars modal closed');
        });

        // 17. Optimization Modal: Preview Does Not Mutate, Apply Optimizes & Single History Entry
        await test('17. Optimization Modal: Preview-only on Cancel, Apply persists & single OPTIMIZE log', async () => {
            await cdp.eval(`await window.electronAPI.createEnvVar('E2E__OPT__PATH', ${JSON.stringify(optOrigPath)}, false, false);`);
            await cdp.click('#btn-refresh');
            await cdp.setValue('#search-input', 'E2E__OPT__PATH');
            await cdp.waitFor(`document.querySelector('tr.var-row[data-id="E2E__OPT__PATH"] .btn-optimize') !== null`, 'optimize btn visible');

            await cdp.click('tr.var-row[data-id="E2E__OPT__PATH"] .btn-optimize');
            await cdp.waitFor(`document.getElementById('optimize-overlay').classList.contains('active')`, 'optimize modal open');
            assert.ok(Number(await cdp.eval(`return document.getElementById('optimize-reduction-value').textContent;`)) > 0, 'Savings > 0');
            await cdp.click('#optimize-cancel');

            const afterCancel = await cdp.eval(`return (await window.electronAPI.getEnvVars()).find(v => v.name === 'E2E__OPT__PATH')?.value;`);
            assert.strictEqual(afterCancel, optOrigPath, 'Cancel must not mutate value');

            await cdp.click('tr.var-row[data-id="E2E__OPT__PATH"] .btn-optimize');
            await cdp.click('#optimize-apply');
            await cdp.waitFor(`!document.getElementById('optimize-overlay').classList.contains('active')`, 'optimize applied');

            const afterApply = await cdp.eval(`return (await window.electronAPI.getEnvVars()).find(v => v.name === 'E2E__OPT__PATH')?.value;`);
            assert.ok(afterApply.includes('E2E_OPT_BASE_DIR'), 'Optimized value should reference base variable');

            const hist = await cdp.eval(`return await window.electronAPI.getVarHistory('E2E__OPT__PATH');`);
            assert.strictEqual(hist.filter(h => h.operation === 'OPTIMIZE').length, 1);
            assert.strictEqual(hist.filter(h => h.operation === 'UPDATE').length, 0);
        });

        // 18. History Modal: Sort, Filter, Reveal Protected, Restore, Single Delete, Bulk Delete & Delete Day
        await test('18. History Modal: Sort, filter, protected reveal, restore, single/bulk delete & delete day', async () => {
            await cdp.click('#btn-history');
            await cdp.waitFor(`document.getElementById('history-overlay').classList.contains('active')`, 'history open');
            await cdp.waitFor(`document.querySelectorAll('#history-list .history-item-check').length > 0`, 'history populated');

            // Sort columns
            await cdp.click('.history-sort-col[data-sort="operation"]');
            await cdp.click('.history-sort-col[data-sort="variable_name"]');
            await cdp.click('.history-sort-col[data-sort="timestamp"]');

            // Reveal protected history entry
            const hasProtReveal = await cdp.eval(`return document.querySelector('#history-list .btn-history-reveal') !== null;`);
            assert.strictEqual(hasProtReveal, true, 'Protected history entry should have reveal button');
            await cdp.click('#history-list .btn-history-reveal');

            // Filter to OPTIMIZE & Restore
            await cdp.setValue('#history-search', 'E2E__OPT__PATH');
            await cdp.setValue('#history-op-filter', 'OPTIMIZE');
            await cdp.waitFor(`document.querySelector('#history-list .btn-restore') !== null`, 'restore btn visible');
            await cdp.click('#history-list .btn-restore');
            await cdp.waitFor(`document.getElementById('confirm-overlay').classList.contains('active')`, 'restore confirm open');
            await cdp.click('#confirm-action');
            await cdp.waitFor(`!document.getElementById('history-overlay').classList.contains('active')`, 'history closed on restore');

            const restored = await cdp.eval(`return (await window.electronAPI.getEnvVars()).find(v => v.name === 'E2E__OPT__PATH')?.value;`);
            assert.strictEqual(restored, optOrigPath, 'Restored value should match pre-optimized value');

            // Reopen -> test bulk select + bulk delete + delete day
            await cdp.click('#btn-history');
            await cdp.waitFor(`document.querySelectorAll('#history-list .history-item-check').length >= 2`, 'multiple history rows');
            await cdp.click('#history-list .history-item-check');
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-history-delete-bulk').style.display;`), 'flex');
            await cdp.click('#btn-history-delete-bulk');
            await cdp.click('#confirm-action');

            // Delete Day button (row)
            await cdp.waitFor(`document.querySelector('#history-list .btn-history-delete-day') !== null`, 'delete-day btn visible');
            await cdp.click('#history-list .btn-history-delete-day');
            await cdp.waitFor(`document.getElementById('confirm-overlay').classList.contains('active')`, 'delete-day confirm open');
            await cdp.click('#confirm-action');
            await cdp.waitFor(`document.getElementById('history-list').textContent.includes('No matching history found')`, 'all today logs deleted');
            await cdp.pressKey('Escape');
        });

        // 19. Bulk Delete Selected & Auto Protect
        await test('19. Auto Protect & Bulk Delete Selected via Confirm Modal', async () => {
            await cdp.click('#btn-auto-protect');
            await cdp.setValue('#search-input', 'E2E_ARR_');
            await cdp.waitFor(`document.querySelectorAll('#env-table-body tr.var-row').length === 2`, '2 E2E_ARR rows');
            await cdp.click('#check-all');
            await cdp.click('#btn-delete-bulk');
            await cdp.waitFor(`document.getElementById('confirm-overlay').classList.contains('active')`, 'bulk delete confirm open');
            await cdp.click('#confirm-action');
            await cdp.waitFor(`document.querySelectorAll('#env-table-body tr.var-row').length === 0`, 'bulk deleted rows removed');
            await cdp.click('#btn-clear-search');
        });

        // 19b. About Menu, Manual Update Check & Notification Banner UI
        await test('19b. About Menu & Auto-Update UI: About modal, manual check & update states', async () => {
            const pkgVer = require(path.join(projectRoot, 'package.json')).version;
            const badgeText = await cdp.eval(`return document.getElementById('btn-app-version').textContent.trim();`);
            assert.strictEqual(badgeText, `v${pkgVer}`, 'Version badge should show current package.json version');

            // 1. Open About modal from top About menu button and verify content
            await cdp.click('#btn-about');
            await cdp.waitFor(`document.getElementById('about-overlay').classList.contains('active')`, 'about modal opens from About menu');
            assert.strictEqual(await cdp.eval(`return document.getElementById('about-version').textContent.trim();`), `v${pkgVer}`);
            assert.ok(await cdp.eval(`return document.getElementById('about-platform').textContent.trim().length > 1;`));

            // Close via Escape
            await cdp.pressKey('Escape');
            await cdp.waitFor(`!document.getElementById('about-overlay').classList.contains('active')`, 'about modal closes on Escape');

            // 2. Open About modal from version badge and run manual Check for Updates
            await cdp.click('#btn-app-version');
            await cdp.waitFor(`document.getElementById('about-overlay').classList.contains('active')`, 'about modal opens from version badge');
            await cdp.click('#btn-about-check-update');
            await cdp.waitFor(`
                !document.getElementById('btn-about-check-update').disabled &&
                document.getElementById('about-update-status').textContent.includes('latest version')
            `, 'manual update check completes and updates About status');
            assert.ok(await cdp.eval(`return document.getElementById('about-last-checked').textContent.includes('Last checked:');`), 'last checked timestamp updated');

            // 3. Simulate available -> downloading -> downloaded -> dismiss (verify both Banner & About modal + indicator dot)
            await cdp.eval(`
                window.handleUpdateStatus({ status: 'available', currentVersion: '${pkgVer}', latestVersion: '9.9.9', canAutoInstall: true });
            `);
            assert.strictEqual(await cdp.eval(`return document.getElementById('update-banner').style.display;`), 'flex');
            assert.ok(await cdp.eval(`return document.getElementById('update-banner-text').textContent.includes('v9.9.9');`));
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-update-action').textContent.trim();`), 'Download & Install');
            assert.strictEqual(await cdp.eval(`return document.getElementById('about-update-dot').style.display;`), 'inline-block');
            assert.ok(await cdp.eval(`return document.getElementById('about-update-status').textContent.includes('v9.9.9');`));
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-about-update-action').textContent.trim();`), 'Download & Install');

            await cdp.eval(`
                window.handleUpdateStatus({ status: 'downloading', currentVersion: '${pkgVer}', latestVersion: '9.9.9', canAutoInstall: true, percent: 65 });
            `);
            assert.strictEqual(await cdp.eval(`return document.getElementById('update-progress-fill').style.width;`), '65%');
            assert.strictEqual(await cdp.eval(`return document.getElementById('about-update-progress-fill').style.width;`), '65%');

            await cdp.eval(`
                window.handleUpdateStatus({ status: 'downloaded', currentVersion: '${pkgVer}', latestVersion: '9.9.9', canAutoInstall: true, percent: 100 });
            `);
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-update-action').textContent.trim();`), 'Restart & Install');
            assert.strictEqual(await cdp.eval(`return document.getElementById('btn-about-update-action').textContent.trim();`), 'Restart & Install');

            await cdp.click('#about-ok');
            await cdp.waitFor(`!document.getElementById('about-overlay').classList.contains('active')`, 'about modal closes via Close button');
            await cdp.click('#btn-update-dismiss');
            assert.strictEqual(await cdp.eval(`return document.getElementById('update-banner').style.display;`), 'none');
        });

        // 20. Zero Console Errors & Zero Uncaught Exceptions
        await test('20. Integrity: Zero Console Errors, Zero DOM Errors & Zero Uncaught Exceptions', async () => {
            assert.deepStrictEqual(cdp.pageExceptions, [], `Uncaught exceptions: ${cdp.pageExceptions.join(' | ')}`);
            assert.deepStrictEqual(cdp.consoleErrors, [], `Console/DOM errors: ${cdp.consoleErrors.join(' | ')}`);
        });

    } finally {
        cdp?.close();
        try { proc.kill(); } catch { /* ignore */ }
        await new Promise(r => setTimeout(r, 400));
        for (const f of exportedFiles) {
            try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ }
        }
        try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch { /* ignore */ }
    }

    const passed = results.filter(r => r.passed).length;
    const failed = results.filter(r => !r.passed).length;
    console.log(`\nUI E2E Summary: ${passed} passed, ${failed} failed (total ${results.length})`);
    if (failed > 0) {
        if (stderrBuf.trim()) console.error('\nElectron stderr:\n' + stderrBuf.slice(-2000));
        process.exit(1);
    }
}

runSuite().catch(err => {
    console.error('UI E2E suite crashed:', err);
    process.exit(1);
});
