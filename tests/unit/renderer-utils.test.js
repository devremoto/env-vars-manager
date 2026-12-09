const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

let utils;
let state;

describe('renderer/utils.ts — Pure utility & protection helpers', () => {
    before(async () => {
        const utilsUrl = pathToFileURL(path.resolve(__dirname, '..', '..', 'dist', 'renderer', 'utils.js')).href;
        const stateUrl = pathToFileURL(path.resolve(__dirname, '..', '..', 'dist', 'renderer', 'state.js')).href;
        utils = await import(utilsUrl);
        ({ state } = await import(stateUrl));
    });

    it('splitVarName splits only on __ and : and strips empty segments', () => {
        assert.deepEqual(utils.splitVarName('APP__PROD__API_KEY'), ['APP', 'PROD', 'API_KEY']);
        assert.deepEqual(utils.splitVarName('/resourceapi:entra:clientid'), ['/resourceapi', 'entra', 'clientid']);
        assert.deepEqual(utils.splitVarName('APP__SUB:LEAF'), ['APP', 'SUB', 'LEAF']);
        assert.deepEqual(utils.splitVarName('__LEADING__TRAILING__'), ['LEADING', 'TRAILING']);
        assert.deepEqual(utils.splitVarName('SINGLE_UNDERSCORE_VAR'), ['SINGLE_UNDERSCORE_VAR']);
    });

    it('isPathLike detects Windows paths, Unix paths, and env-var paths while rejecting plain text', () => {
        assert.equal(utils.isPathLike('C:\\Users\\Dev\\bin'), true);
        assert.equal(utils.isPathLike('/usr/local/bin:/usr/bin'), true);
        assert.equal(utils.isPathLike('%APPDATA%\\npm'), true);
        assert.equal(utils.isPathLike('$HOME/bin'), true);
        assert.equal(utils.isPathLike('plain-string-value'), false);
        assert.equal(utils.isPathLike(''), false);
    });

    it('isUrlLike detects HTTP/HTTPS URLs and rejects non-URLs', () => {
        assert.equal(utils.isUrlLike('https://api.example.com/v1'), true);
        assert.equal(utils.isUrlLike('http://localhost:3000'), true);
        assert.equal(utils.isUrlLike('C:\\Windows\\System32'), false);
        assert.equal(utils.isUrlLike(''), false);
    });

    it('truncate shortens strings beyond max length and preserves shorter ones', () => {
        assert.equal(utils.truncate('hello world', 5), 'hello...');
        assert.equal(utils.truncate('short', 10), 'short');
        assert.equal(utils.truncate('', 5), '');
    });

    it('isProtected & getMaskedValue handle case-insensitive protection and reveal flag', () => {
        state.protectedVars = new Set(['My_Secret_Key']);
        assert.equal(utils.isProtected('my_secret_key'), true);
        assert.equal(utils.isProtected('MY_SECRET_KEY'), true);
        assert.equal(utils.isProtected('PUBLIC_VAR'), false);

        assert.equal(utils.getMaskedValue('MY_SECRET_KEY', 'top-secret', false), utils.MODAL_MASK);
        assert.equal(utils.getMaskedValue('MY_SECRET_KEY', 'top-secret', true), 'top-secret');
        assert.equal(utils.getMaskedValue('PUBLIC_VAR', 'visible', false), 'visible');
    });

    it('SENSITIVE_KEYWORDS covers all required security keywords', () => {
        for (const kw of ['KEY', 'SECRET', 'PASS', 'TOKEN', 'AUTH', 'CLIENTID', 'CLIENT_ID']) {
            assert.ok(utils.SENSITIVE_KEYWORDS.includes(kw), `Missing keyword: ${kw}`);
        }
    });
});
