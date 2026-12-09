const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SystemProfileService } = require('../../dist/main/services/system-profile-service');

describe('system-profile-service.ts — Shell Profile helpers', () => {
    let tmpDir;
    let profilePath;

    beforeEach(() => {
        delete process.env.ENV_VARS_TEST_MODE;
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-vars-unit-profile-'));
        profilePath = path.join(tmpDir, '.bashrc');
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('creates a missing profile file and writes export line', () => {
        SystemProfileService.updateShellProfile(profilePath, 'APP_MODE', 'production');
        assert.equal(fs.readFileSync(profilePath, 'utf-8').trim(), 'export APP_MODE="production"');
    });

    it('updates an existing export in place without duplicating', () => {
        fs.writeFileSync(profilePath, 'export FIRST="1"\nexport APP_MODE="dev"\nexport LAST="2"\n', 'utf-8');
        SystemProfileService.updateShellProfile(profilePath, 'APP_MODE', 'staging');

        const lines = fs.readFileSync(profilePath, 'utf-8').trim().split(/\r?\n/);
        assert.deepEqual(lines, [
            'export FIRST="1"',
            'export APP_MODE="staging"',
            'export LAST="2"'
        ]);
    });

    it('escapes regex metacharacters in variable names when updating and removing', () => {
        SystemProfileService.updateShellProfile(profilePath, 'ProgramFiles(x86)', 'C:/PF86');
        SystemProfileService.updateShellProfile(profilePath, 'FOO.BAR+1', 'initial');
        SystemProfileService.updateShellProfile(profilePath, 'FOO_BAR1', 'neighbor');

        // Updating FOO.BAR+1 must NOT match FOO_BAR1!
        SystemProfileService.updateShellProfile(profilePath, 'FOO.BAR+1', 'updated');
        let content = fs.readFileSync(profilePath, 'utf-8');
        assert.ok(content.includes('export FOO.BAR+1="updated"'));
        assert.ok(content.includes('export FOO_BAR1="neighbor"'));

        // Removing ProgramFiles(x86) works literally
        SystemProfileService.removeFromShellProfile(profilePath, 'ProgramFiles(x86)');
        content = fs.readFileSync(profilePath, 'utf-8');
        assert.ok(!content.includes('ProgramFiles(x86)'));
        assert.ok(content.includes('export FOO_BAR1="neighbor"'));
    });

    it('safely no-ops when removing from a non-existent profile file', () => {
        assert.doesNotThrow(() => {
            SystemProfileService.removeFromShellProfile(path.join(tmpDir, 'missing.rc'), 'ANY_VAR');
        });
    });
});
