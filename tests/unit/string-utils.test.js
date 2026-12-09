const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { expandEnvVars } = require('../../dist/main/utils/string-utils');

describe('string-utils.ts — expandEnvVars', () => {
    const origPlatform = os.platform;
    const savedEnv = { ...process.env };

    afterEach(() => {
        os.platform = origPlatform;
        for (const k of Object.keys(process.env)) {
            if (!(k in savedEnv)) delete process.env[k];
        }
        Object.assign(process.env, savedEnv);
    });

    it('returns empty or falsy strings unchanged', () => {
        assert.equal(expandEnvVars(''), '');
        assert.equal(expandEnvVars(undefined), undefined);
    });

    it('expands Windows %VAR% placeholders including case-insensitive lookup', () => {
        os.platform = () => 'win32';
        process.env.UNIT_TEST_DIR = 'C:\\Work\\Project';
        process.env.UNIT_SUB = 'dist';

        assert.equal(
            expandEnvVars('%UNIT_TEST_DIR%\\%unit_sub%\\app.exe'),
            'C:\\Work\\Project\\dist\\app.exe'
        );
    });

    it('preserves unknown Windows %VAR% placeholders untouched', () => {
        os.platform = () => 'win32';
        delete process.env.DOES_NOT_EXIST_XYZ;

        assert.equal(expandEnvVars('%DOES_NOT_EXIST_XYZ%\\bin'), '%DOES_NOT_EXIST_XYZ%\\bin');
    });

    it('expands Unix $VAR and ${VAR} placeholders and leaves unknown ones intact', () => {
        os.platform = () => 'linux';
        process.env.UNIT_HOME = '/home/tester';
        process.env.UNIT_ENV = 'prod';
        delete process.env.UNKNOWN_UNIX_VAR;

        assert.equal(
            expandEnvVars('$UNIT_HOME/${UNIT_ENV}/$UNKNOWN_UNIX_VAR/${UNKNOWN_UNIX_VAR}'),
            '/home/tester/prod/$UNKNOWN_UNIX_VAR/${UNKNOWN_UNIX_VAR}'
        );
    });
});
