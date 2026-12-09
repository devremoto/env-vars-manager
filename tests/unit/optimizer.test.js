const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { optimizeValue, suggestCustomPrefixes } = require('../../dist/optimizer');

const isWin = process.platform === 'win32';
const sep = isWin ? ';' : ':';
const slash = isWin ? '\\' : '/';
const wrap = (name) => (isWin ? `%${name}%` : `$${name}`);

describe('optimizer.ts', () => {
    describe('optimizeValue', () => {
        const baseVars = isWin
            ? {
                USERPROFILE: 'C:\\Users\\Developer',
                APPDATA: 'C:\\Users\\Developer\\AppData\\Roaming',
                JAVA_HOME: 'C:\\Program Files\\Java\\jdk-21\\',
                SHORT: 'C:\\a'
            }
            : {
                HOME: '/home/developer',
                XDG_CONFIG_HOME: '/home/developer/.config',
                JAVA_HOME: '/usr/lib/jvm/java-21/',
                SHORT: '/tmp'
            };

        it('replaces longest matching prefix instead of shorter parent prefix', () => {
            const target = isWin
                ? 'C:\\Users\\Developer\\AppData\\Roaming\\npm'
                : '/home/developer/.config/npm';
            const expectedVar = isWin ? 'APPDATA' : 'XDG_CONFIG_HOME';

            const res = optimizeValue('PATH', target, baseVars);
            assert.equal(res.optimizedValue, `${wrap(expectedVar)}${slash}npm`);
            assert.ok(res.lengthReduced > 0);
        });

        it('optimizes multiple separated paths in one value', () => {
            const p1 = isWin ? 'C:\\Users\\Developer\\AppData\\Roaming\\npm' : '/home/developer/.config/npm';
            const p2 = isWin ? 'C:\\Program Files\\Java\\jdk-21\\bin' : '/usr/lib/jvm/java-21/bin';
            const p3 = isWin ? 'D:\\Standalone\\Tools' : '/opt/standalone/tools';
            const expectedFirst = isWin ? 'APPDATA' : 'XDG_CONFIG_HOME';

            const res = optimizeValue('PATH', [p1, p2, p3].join(sep), baseVars);
            assert.equal(
                res.optimizedValue,
                [`${wrap(expectedFirst)}${slash}npm`, `${wrap('JAVA_HOME')}${slash}bin`, p3].join(sep)
            );
            assert.ok(res.lengthReduced > 0);
        });

        it('handles base variables that end with a trailing slash', () => {
            const target = isWin
                ? 'C:\\Program Files\\Java\\jdk-21\\bin\\javac.exe'
                : '/usr/lib/jvm/java-21/bin/javac';

            const res = optimizeValue('JAVAC_BIN', target, baseVars);
            assert.equal(res.optimizedValue, `${wrap('JAVA_HOME')}${slash}bin${slash}${isWin ? 'javac.exe' : 'javac'}`);
        });

        it('does not replace partial directory name collisions', () => {
            const target = isWin
                ? 'C:\\Users\\DeveloperBackup\\bin'
                : '/home/developer-backup/bin';

            const res = optimizeValue('CUSTOM', target, baseVars);
            assert.equal(res.optimizedValue, target);
            assert.equal(res.lengthReduced, 0);
        });

        it('does not self-reference the variable being optimized', () => {
            const selfVal = isWin ? 'C:\\Users\\Developer' : '/home/developer';
            const selfKey = isWin ? 'USERPROFILE' : 'HOME';

            const res = optimizeValue(selfKey, selfVal, baseVars);
            assert.equal(res.optimizedValue, selfVal);
            assert.equal(res.lengthReduced, 0);
        });

        it('ignores candidate variables whose values are 5 characters or shorter', () => {
            const target = isWin ? 'C:\\a\\subdir' : '/tmp/subdir';
            const res = optimizeValue('TEST_VAR', target, baseVars);
            assert.equal(res.optimizedValue, target);
            assert.equal(res.lengthReduced, 0);
        });

        it('matches exact value equality cleanly with empty remainder', () => {
            const exact = isWin ? 'C:\\Users\\Developer\\AppData\\Roaming' : '/home/developer/.config';
            const expectedVar = isWin ? 'APPDATA' : 'XDG_CONFIG_HOME';

            const res = optimizeValue('MY_CONFIG_DIR', exact, baseVars);
            assert.equal(res.optimizedValue, wrap(expectedVar));
        });

        it('matches case-insensitively', () => {
            const lower = isWin
                ? 'c:\\users\\developer\\appdata\\roaming\\bin'
                : '/HOME/DEVELOPER/.CONFIG/bin';
            const expectedVar = isWin ? 'APPDATA' : 'XDG_CONFIG_HOME';

            const res = optimizeValue('MY_PATH', lower, baseVars);
            assert.equal(res.optimizedValue, `${wrap(expectedVar)}${slash}bin`);
        });
    });

    describe('suggestCustomPrefixes', () => {
        it('suggests prefixes longer than 12 chars occurring at least 3 times, capped at 5', () => {
            const p = isWin ? 'C:\\LongSharedDirectory\\Tools' : '/opt/long-shared-directory/tools';
            const values = [
                `${p}${slash}a${sep}${p}${slash}b`,
                `${p}${slash}c`,
                `${p}${slash}d`,
                ''
            ];

            const suggestions = suggestCustomPrefixes(values);
            assert.ok(suggestions.length >= 1 && suggestions.length <= 5);
            assert.equal(suggestions[0].name, 'PREFIX_1');
            assert.equal(suggestions[0].value, p);
        });

        it('returns empty array when no prefix meets frequency or length thresholds', () => {
            const suggestions = suggestCustomPrefixes([
                isWin ? 'C:\\a\\b' : '/a/b',
                isWin ? 'D:\\UniquePathOne\\bin' : '/opt/unique-one/bin',
                isWin ? 'E:\\UniquePathTwo\\bin' : '/opt/unique-two/bin'
            ]);
            assert.deepEqual(suggestions, []);
        });
    });
});
