const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let dbMod;
let tmpDir;

describe('db.ts — SQLite variables & history operations', () => {
    const origLoad = Module._load;

    before(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-vars-unit-db-'));
        Module._load = function (req, parent, isMain) {
            if (req === 'electron') {
                return { app: { getPath: () => tmpDir } };
            }
            return origLoad.apply(this, arguments);
        };
        dbMod = require('../../dist/db');
        await dbMod.initDB();
    });

    after(() => {
        Module._load = origLoad;
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* sqlite lock may release on exit */ }
    });

    it('inserts variables, skips no-op updates, and logs CREATE / UPDATE history', async () => {
        await dbMod.upsertVariable('UNIT_A', 'v1', 'user', false);
        const row1 = await dbMod.getVariableByName('UNIT_A');
        assert.equal(row1.value, 'v1');
        assert.equal(row1.scope, 'user');

        // Identical upsert should NOT create another history entry
        await dbMod.upsertVariable('UNIT_A', 'v1', 'user', false);
        let hist = await dbMod.getHistory('UNIT_A');
        assert.equal(hist.length, 1);
        assert.equal(hist[0].operation, 'CREATE');

        // Value update logs UPDATE with old_value and new_value
        await dbMod.upsertVariable('UNIT_A', 'v2', 'user', true);
        hist = await dbMod.getHistory('UNIT_A');
        assert.equal(hist.length, 2);
        const upd = hist.find(h => h.operation === 'UPDATE');
        assert.equal(upd.old_value, 'v1');
        assert.equal(upd.new_value, 'v2');
        assert.equal(Boolean(upd.was_protected), true);
    });

    it('respects skipHistory flag on upsertVariable and deleteVariable', async () => {
        await dbMod.upsertVariable('UNIT_SKIP', 'orig', 'user', false, true);
        assert.equal((await dbMod.getHistory('UNIT_SKIP')).length, 0);

        await dbMod.upsertVariable('UNIT_SKIP', 'changed', 'user', false, true);
        assert.equal((await dbMod.getVariableByName('UNIT_SKIP')).value, 'changed');
        assert.equal((await dbMod.getHistory('UNIT_SKIP')).length, 0);

        await dbMod.deleteVariable('UNIT_SKIP', false, true);
        assert.equal(await dbMod.getVariableByName('UNIT_SKIP'), undefined);
        assert.equal((await dbMod.getHistory('UNIT_SKIP')).length, 0);
    });

    it('logs DELETE history and no-ops when deleting a missing variable', async () => {
        await dbMod.upsertVariable('UNIT_DEL', 'bye', 'system', false);
        await dbMod.deleteVariable('UNIT_DEL', false);
        assert.equal(await dbMod.getVariableByName('UNIT_DEL'), undefined);

        const hist = await dbMod.getHistory('UNIT_DEL');
        assert.ok(hist.some(h => h.operation === 'DELETE' && h.old_value === 'bye' && h.new_value === null));

        // Second delete should no-op
        await dbMod.deleteVariable('UNIT_DEL', false);
        assert.equal((await dbMod.getHistory('UNIT_DEL')).length, hist.length);
    });

    it('supports getAllVariables sorted by name, getHistoryById, deleteHistory, and deleteHistoryByDay', async () => {
        await dbMod.upsertVariable('UNIT_Z', 'z', 'user', false);
        await dbMod.upsertVariable('UNIT_B', 'b', 'user', false);
        const all = await dbMod.getAllVariables();
        const names = all.map(v => v.name);
        assert.deepEqual(names, [...names].sort());

        // Fetch by ID & delete single entry
        const allHist = await dbMod.getHistory();
        assert.ok(allHist.length >= 2);
        const targetId = allHist[0].id;
        const single = await dbMod.getHistoryById(targetId);
        assert.equal(single.id, targetId);

        await dbMod.deleteHistory([]); // empty no-op
        await dbMod.deleteHistory([targetId]);
        assert.equal(await dbMod.getHistoryById(targetId), undefined);

        // Delete today's local day logs
        const now = new Date();
        const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const deletedCount = await dbMod.deleteHistoryByDay(todayLocal);
        assert.ok(deletedCount >= 1);
        assert.equal((await dbMod.getHistory()).length, 0);
    });
});
