const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

let parseCsvLine;
let parseImportContent;

describe('export-handlers.ts — parseCsvLine & parseImportContent', () => {
    const origLoad = Module._load;

    before(() => {
        Module._load = function (req, parent, isMain) {
            if (req === 'electron') {
                return { ipcMain: { handle() {} }, dialog: {}, BrowserWindow: class {}, shell: {} };
            }
            return origLoad.apply(this, arguments);
        };
        ({ parseCsvLine, parseImportContent } = require('../../dist/main/ipc/export-handlers'));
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

    describe('parseImportContent', () => {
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

        it('flattens nested JSON objects and nested arrays of objects', () => {
            const content = JSON.stringify({
                DB: { HOST: 'localhost', PORT: 5432 },
                NODES: [{ NAME: 'n1' }, { NAME: 'n2' }]
            });
            assert.deepEqual(parseImportContent(content, '.json'), [
                { name: 'DB__HOST', value: 'localhost' },
                { name: 'DB__PORT', value: '5432' },
                { name: 'NODES__1__NAME', value: 'n1' },
                { name: 'NODES__2__NAME', value: 'n2' }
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
});
