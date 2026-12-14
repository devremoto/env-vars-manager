const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const Module = require('module');

let parseCsvLine;
let parseImportContent;
let tryParseJsonOrSnippet;
let parseImportText;

describe('Import parsers — main (export-handlers.ts) & renderer (ImportService.ts)', () => {
    const origLoad = Module._load;

    before(async () => {
        Module._load = function (req, parent, isMain) {
            if (req === 'electron') {
                return { ipcMain: { handle() {} }, dialog: {}, BrowserWindow: class {}, shell: {} };
            }
            return origLoad.apply(this, arguments);
        };
        ({ parseCsvLine, parseImportContent, tryParseJsonOrSnippet } = require('../../dist/main/ipc/export-handlers'));

        const importSvcUrl = pathToFileURL(path.resolve(__dirname, '..', '..', 'dist', 'renderer', 'services', 'ImportService.js')).href;
        ({ parseImportText } = await import(importSvcUrl));
    });

    after(() => {
        Module._load = origLoad;
    });

    describe('parseCsvLine', () => {
        it('splits plain comma-separated fields', () => {
            assert.deepEqual(parseCsvLine('FOO,bar,GROUP'), ['FOO', 'bar', 'GROUP']);
        });

        it('preserves commas inside quoted fields and unescapes doubled quotes', () => {
            assert.deepEqual(
                parseCsvLine('"MY_VAR","a,b,""quoted"",c","MY_GROUP"'),
                ['MY_VAR', 'a,b,"quoted",c', 'MY_GROUP']
            );
        });

        it('handles empty fields', () => {
            assert.deepEqual(parseCsvLine('EMPTY_VAR,"",""'), ['EMPTY_VAR', '', '']);
        });
    });

    describe('parseImportContent (file imports)', () => {
        it('parses JSON array preserving empty string values', () => {
            const content = JSON.stringify([
                { name: 'A', value: '123' },
                { name: 'EMPTY', value: '' }
            ]);
            assert.deepEqual(parseImportContent(content, '.json'), [
                { name: 'A', value: '123' },
                { name: 'EMPTY', value: '' }
            ]);
        });

        it('flattens nested JSON objects and nested arrays of objects with __ or : separator', () => {
            const content = JSON.stringify({
                DB: { HOST: 'localhost', PORT: 5432 },
                NODES: [{ NAME: 'n1' }, { NAME: 'n2' }]
            });
            assert.deepEqual(parseImportContent(content, '.json', '__'), [
                { name: 'DB__HOST', value: 'localhost' },
                { name: 'DB__PORT', value: '5432' },
                { name: 'NODES__1__NAME', value: 'n1' },
                { name: 'NODES__2__NAME', value: 'n2' }
            ]);
            assert.deepEqual(parseImportContent(content, '.json', ':'), [
                { name: 'DB:HOST', value: 'localhost' },
                { name: 'DB:PORT', value: '5432' },
                { name: 'NODES:1:NAME', value: 'n1' },
                { name: 'NODES:2:NAME', value: 'n2' }
            ]);
        });

        it('parses JSON snippet files with comments and trailing commas', () => {
            const snippet = `
                // Section from appsettings.json
                "ConnectionStrings": {
                    "Default": "https://db.example.com/app",
                },
            `;
            assert.equal(tryParseJsonOrSnippet(snippet).matched, true);
            assert.deepEqual(parseImportContent(snippet, '.json', ':'), [
                { name: 'ConnectionStrings:Default', value: 'https://db.example.com/app' }
            ]);
        });

        it('parses CSV files, skipping header & comments and preserving quoted commas', () => {
            const csv = [
                '# comment',
                'Name,Value,Group',
                '"HOST","127.0.0.1","NET"',
                '"LIST","one,two,""three""","MISC"'
            ].join('\n');
            assert.deepEqual(parseImportContent(csv, '.csv'), [
                { name: 'HOST', value: '127.0.0.1' },
                { name: 'LIST', value: 'one,two,"three"' }
            ]);
        });

        it('parses .env and .txt KEY=VALUE lines with comments, quotes, and = inside values', () => {
            const env = [
                '# header comment',
                '',
                'PLAIN=hello',
                'DOUBLE="a=b=c"',
                "SINGLE='quoted val'",
                'INVALID_LINE_NO_EQUALS'
            ].join('\n');
            assert.deepEqual(parseImportContent(env, '.env'), [
                { name: 'PLAIN', value: 'hello' },
                { name: 'DOUBLE', value: 'a=b=c' },
                { name: 'SINGLE', value: 'quoted val' }
            ]);
        });
    });

    describe('parseImportText (textarea JSON snippets & KEY=VALUE)', () => {
        it('parses a single nested JSON snippet with trailing comma and preserves URLs inside strings', () => {
            const snippet = `
                // Copied from appsettings.json
                "ConnectionStrings": {
                    "Primary": "Server=localhost;Database=app",
                    "ApiUrl": "https://api.example.com/v1",
                },
            `;
            const vars = parseImportText(snippet, '__');
            assert.deepEqual(vars, [
                { name: 'ConnectionStrings__Primary', value: 'Server=localhost;Database=app', isSystem: false },
                { name: 'ConnectionStrings__ApiUrl', value: 'https://api.example.com/v1', isSystem: false }
            ]);
        });

        it('parses multiple sibling JSON properties and array snippets using : separator', () => {
            const snippet = `
                "Auth": { "ClientId": "abc", "Enabled": true },
                "Origins": ["https://a.com", "https://b.com"],
                /* block comment */
                "Timeout": 30,
            `;
            const vars = parseImportText(snippet, ':');
            assert.deepEqual(vars, [
                { name: 'Auth:ClientId', value: 'abc', isSystem: false },
                { name: 'Auth:Enabled', value: 'true', isSystem: false },
                { name: 'Origins:1', value: 'https://a.com', isSystem: false },
                { name: 'Origins:2', value: 'https://b.com', isSystem: false },
                { name: 'Timeout', value: '30', isSystem: false }
            ]);
        });

        it('parses comma-separated JSON object snippets as array entries', () => {
            const snippet = `{ "name": "FIRST", "value": "1" }, { "name": "SECOND", "value": "2" },`;
            const vars = parseImportText(snippet);
            assert.deepEqual(vars.map(v => ({ name: v.name, value: v.value })), [
                { name: 'FIRST', value: '1' },
                { name: 'SECOND', value: '2' }
            ]);
        });

        it('does not misparse KEY=VALUE lines containing colons as JSON', () => {
            const text = 'SERVICE_URL=https://example.com:8443/api\nPORT=3000';
            const vars = parseImportText(text, ':');
            assert.deepEqual(vars, [
                { name: 'SERVICE_URL', value: 'https://example.com:8443/api', isSystem: false },
                { name: 'PORT', value: '3000', isSystem: false }
            ]);
        });
    });
});
