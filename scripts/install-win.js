const { spawnSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectDir = path.resolve(__dirname, '..');
const releaseDir = path.join(projectDir, 'release');
const args = process.argv.slice(2);
const buildOnly = args.includes('--build-only');
const silentInstall = args.includes('--silent');

const env = {
    ...process.env,
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    CSC_FOR_PULL_REQUEST: 'false',
    WIN_CSC_LINK: '',
    WIN_CSC_KEY_PASSWORD: ''
};
delete env.ELECTRON_RUN_AS_NODE;

function run(cmd, cmdArgs) {
    const res = spawnSync(cmd, cmdArgs, {
        cwd: projectDir,
        stdio: 'inherit',
        shell: true,
        env
    });
    if (res.status !== 0) {
        process.exit(res.status || 1);
    }
}

// 1. Ensure icons exist
if (!fs.existsSync(path.join(projectDir, 'build', 'icon.ico'))) {
    console.log('Generating application icons...');
    run('node', ['scripts/generate-icon.js']);
}

// 2. Build TypeScript + copy assets + package Windows NSIS installer
console.log('Building Environment Variables Manager Windows installer...');
run('npm', ['run', 'pack:win']);

// 3. Locate the generated NSIS installer
const installers = fs.existsSync(releaseDir)
    ? fs.readdirSync(releaseDir)
        .filter(f => f.toLowerCase().endsWith('.exe') && f.toLowerCase().includes('setup'))
        .map(f => ({
            name: f,
            fullPath: path.join(releaseDir, f),
            mtime: fs.statSync(path.join(releaseDir, f)).mtimeMs
        }))
        .sort((a, b) => b.mtime - a.mtime)
    : [];

if (installers.length === 0) {
    console.error('ERROR: No Windows installer (.exe) was found in release/.');
    process.exit(1);
}

const installerPath = installers[0].fullPath;
console.log(`\nInstaller ready: ${installerPath}`);

if (buildOnly) {
    process.exit(0);
}

// 4. Launch the installer
if (silentInstall) {
    console.log('Running silent installation...');
    const installRes = spawnSync(installerPath, ['/S'], { stdio: 'inherit', env });
    if (installRes.status !== 0) {
        console.error(`Silent installation failed with exit code ${installRes.status}`);
        process.exit(installRes.status || 1);
    }
    const localAppData = process.env.LOCALAPPDATA || '';
    const installedExe = path.join(localAppData, 'Programs', 'env-vars-manager', 'Environment Variables Manager.exe');
    console.log('Installation complete! You can launch it from Start Menu, Desktop, or Win+R -> env-vars.');
    if (fs.existsSync(installedExe)) {
        console.log('Launching Environment Variables Manager...');
        spawn(installedExe, [], { detached: true, stdio: 'ignore', env }).unref();
    }
} else {
    console.log('Launching installer wizard (the app will open automatically after finishing)...');
    spawn(installerPath, [], { detached: true, stdio: 'ignore', env }).unref();
}
