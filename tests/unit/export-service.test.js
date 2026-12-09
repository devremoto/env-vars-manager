const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let ExportService;
let tmpDir;
const shellCalls = [];

describe('export-service.ts — ExportService', () => {
    const origLoad = Module._load;

    before(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-vars-unit-export-'));
        process.env.ENV_VARS_TEST_MODE = '1';
        Module._load = function (req, parent, isMain) {
            if (req === 'electron') {
                return {
                    shell: {
                        openExternal: (u) => shellCalls.push(['openExternal', u]),
                        openPath: (p) => shellCalls.push(['openPath', p])
                    },
                    BrowserWindow: class {
                        async loadURL() {}
                        close() {}
                        isDestroyed() { return false; }
                        webContents = { async printToPDF() { return Buffer.from('%PDF-1.4\n%%EOF'); } };
                    }
                };
            }
            return origLoad.apply(this, arguments);
        };
        ({ ExportService } = require('../../dist/main/services/export-service'));
    });

    after(() => {
        Module._load = origLoad;
        delete process.env.ENV_VARS_TEST_MODE;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const sampleVars = [
        { name: 'APP__DB__HOST', value: 'localhost', isProtected: false, groupName: 'APP' },
        { name: 'APP__DB__PASSWORD', value: '<p@ss>&"word"', isProtected: true, groupName: 'APP' },
        { name: 'APP:ITEMS:1', value: 'first', isProtected: false, groupName: 'APP' },
        { name: 'APP:ITEMS:2', value: 'second', isProtected: false, groupName: 'APP' },
        { name: 'COMMA_VAR', value: 'a,"b",c', isProtected: false, groupName: 'MISC' }
    ];

    it('exports JSON with masking, maskBlank, excludeProtected, and unmasked modes', async () => {
        const fMasked = path.join(tmpDir, 'masked.json');
        await ExportService.handleExport(sampleVars, 'json', true, 'standard', '', 'save', false, false, fMasked);
        const masked = JSON.parse(fs.readFileSync(fMasked, 'utf-8'));
        assert.equal(masked.find(v => v.name === 'APP__DB__PASSWORD').value, '********');

        const fBlank = path.join(tmpDir, 'blank.json');
        await ExportService.handleExport(sampleVars, 'json', true, 'standard', '', 'save', false, true, fBlank);
        const blank = JSON.parse(fs.readFileSync(fBlank, 'utf-8'));
        assert.equal(blank.find(v => v.name === 'APP__DB__PASSWORD').value, '');

        const fExcl = path.join(tmpDir, 'excl.json');
        await ExportService.handleExport(sampleVars, 'json', true, 'standard', '', 'save', true, false, fExcl);
        const excl = JSON.parse(fs.readFileSync(fExcl, 'utf-8'));
        assert.equal(excl.some(v => v.name === 'APP__DB__PASSWORD'), false);

        const fPlain = path.join(tmpDir, 'plain.json');
        await ExportService.handleExport(sampleVars, 'json', false, 'standard', '', 'save', false, false, fPlain);
        const plain = JSON.parse(fs.readFileSync(fPlain, 'utf-8'));
        assert.equal(plain.find(v => v.name === 'APP__DB__PASSWORD').value, '<p@ss>&"word"');
    });

    it('exports CSV with proper double-quote escaping', async () => {
        const fCsv = path.join(tmpDir, 'out.csv');
        const res = await ExportService.handleExport(sampleVars, 'csv', true, 'standard', '', 'save', false, false, fCsv);
        assert.equal(res.success, true);
        const content = fs.readFileSync(fCsv, 'utf-8');
        assert.ok(content.startsWith('Name,Value,Group\n'));
        assert.ok(content.includes('"COMMA_VAR","a,""b"",c","MISC"'));
    });

    it('exports .env with commented masked protected vars and .txt without comment', async () => {
        const fEnv = path.join(tmpDir, 'out.env');
        await ExportService.handleExport(sampleVars, 'env', true, 'standard', '', 'save', false, false, fEnv);
        const envText = fs.readFileSync(fEnv, 'utf-8');
        assert.ok(envText.includes('# APP__DB__PASSWORD=********'));
        assert.ok(envText.includes('APP__DB__HOST=localhost'));

        const fTxt = path.join(tmpDir, 'out.txt');
        await ExportService.handleExport(sampleVars, 'txt', true, 'standard', '', 'save', false, false, fTxt);
        const txtText = fs.readFileSync(fTxt, 'utf-8');
        assert.ok(txtText.includes('\nAPP__DB__PASSWORD=********\n'));
    });

    it('exports HTML with escaped special characters, group headers, and column headers', async () => {
        const fHtml = path.join(tmpDir, 'out.html');
        const res = await ExportService.handleExport(sampleVars, 'html', false, 'standard', '', 'save', false, false, fHtml);
        assert.equal(res.success, true);
        const html = fs.readFileSync(fHtml, 'utf-8');
        assert.ok(html.includes('class="group-header"'));
        assert.ok(html.includes('class="col-headers"'));
        assert.ok(html.includes('&lt;p@ss&gt;&amp;&quot;word&quot;'));
    });

    it('exports PDF and DOCX binaries cleanly', async () => {
        const fPdf = path.join(tmpDir, 'out.pdf');
        const rPdf = await ExportService.handleExport(sampleVars, 'pdf', true, 'standard', '', 'save', false, false, fPdf);
        assert.equal(rPdf.success, true);
        assert.equal(fs.readFileSync(fPdf).subarray(0, 5).toString('ascii'), '%PDF-');

        const fDocx = path.join(tmpDir, 'out.docx');
        const rDocx = await ExportService.handleExport(sampleVars, 'docx', true, 'standard', '', 'save', false, false, fDocx);
        assert.equal(rDocx.success, true);
        assert.equal(fs.readFileSync(fDocx).subarray(0, 2).toString('ascii'), 'PK');
        assert.ok(fs.statSync(fDocx).size > 2000);
    });

    it('exports appsettings.json with nested hierarchy, array conversion (0-based & 1-based), and includePrefix=false', async () => {
        const appVars = [
            { name: 'APP__DB__HOST', value: 'db.local', isProtected: false },
            { name: 'APP__SERVERS__1__HOST', value: 's1', isProtected: false },
            { name: 'APP__SERVERS__2__HOST', value: 's2', isProtected: false },
            { name: 'APP__ZERO__0', value: 'z0', isProtected: false },
            { name: 'APP__ZERO__1', value: 'z1', isProtected: false }
        ];

        const fWithPrefix = path.join(tmpDir, 'appsettings.with.json');
        await ExportService.handleExport(appVars, 'script', false, 'appsettings', 'Prod|true', 'save', false, false, fWithPrefix);
        const withP = JSON.parse(fs.readFileSync(fWithPrefix, 'utf-8'));
        assert.equal(withP.APP.DB.HOST, 'db.local');
        assert.deepEqual(withP.APP.SERVERS, [{ HOST: 's1' }, { HOST: 's2' }]);
        assert.deepEqual(withP.APP.ZERO, ['z0', 'z1']);

        const fNoPrefix = path.join(tmpDir, 'appsettings.noprefix.json');
        await ExportService.handleExport(appVars, 'script', false, 'appsettings', 'Prod|false', 'save', false, false, fNoPrefix);
        const noP = JSON.parse(fs.readFileSync(fNoPrefix, 'utf-8'));
        assert.equal(noP.DB.HOST, 'db.local');
        assert.deepEqual(noP.SERVERS, [{ HOST: 's1' }, { HOST: 's2' }]);
    });

    it('exports script modes: standard (win set/setx/powershell & linux), aws, azure, terraform, github', async () => {
        const tiny = [{ name: 'MY_KEY', value: 'val1', isProtected: false }];
        const cases = [
            ['standard', 'windows|set', 'set "MY_KEY=val1"'],
            ['standard', 'windows|setx', 'setx MY_KEY "val1"'],
            ['standard', 'windows|powershell', '[Environment]::SetEnvironmentVariable("MY_KEY", "val1", "User")'],
            ['standard', 'linux|set', 'cat <<EOF >> ~/.bashrc'],
            ['aws', '', 'export AWS_MY_KEY="val1"'],
            ['azure', '', 'az configure --defaults MY_KEY="val1"'],
            ['terraform', '', 'my_key = "val1"'],
            ['github', 'owner/repo', 'gh secret set MY_KEY -b"val1" --repo owner/repo']
        ];

        for (let i = 0; i < cases.length; i++) {
            const [mode, extra, expected] = cases[i];
            const outPath = path.join(tmpDir, `script_${i}.txt`);
            const res = await ExportService.handleExport(tiny, 'script', false, mode, extra, 'save', false, false, outPath);
            assert.equal(res.success, true);
            const txt = fs.readFileSync(outPath, 'utf-8');
            assert.ok(txt.includes(expected), `Mode ${mode} (${extra}) should contain ${expected}, got:\n${txt}`);
        }
    });

    it('returns error on unsupported export format', async () => {
        const res = await ExportService.handleExport(sampleVars, 'xml', true, 'standard', '', 'save', false, false, path.join(tmpDir, 'x.xml'));
        assert.equal(res.success, false);
        assert.ok(res.error.includes('Unsupported format'));
    });
});
