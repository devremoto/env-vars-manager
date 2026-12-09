const fs = require('fs');
const path = require('path');

// Electron fuse sentinel (v1): flip fuse 0 (RunAsNode) from '1' to '0'
// so ELECTRON_RUN_AS_NODE in the user's system environment never breaks
// launching the installed desktop app.
const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');

function embedWindowsIconAndMetadata(exePath, projectDir, appInfo) {
    const iconPath = path.join(projectDir, 'build', 'icon.ico');
    if (!fs.existsSync(iconPath)) {
        console.warn(`[afterPack] Icon not found at ${iconPath}; skipping icon embed.`);
        return;
    }

    const ResEdit = require('resedit');
    const exeData = fs.readFileSync(exePath);
    const exe = ResEdit.NtExecutable.from(exeData, { ignoreCert: true });
    const res = ResEdit.NtExecutableResource.from(exe);

    // 1. Replace embedded EXE icon with build/icon.ico (shows on taskbar, Start Menu, Desktop, Explorer)
    const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
    const existingGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
    const iconGroupId = existingGroups.length > 0 ? existingGroups[0].id : 1;
    const iconLang = existingGroups.length > 0 ? existingGroups[0].lang : 1033;

    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
        res.entries,
        iconGroupId,
        iconLang,
        iconFile.icons.map(item => item.data)
    );

    // 2. Update Windows file metadata so Task Manager & taskbar tooltip show the app name instead of "Electron"
    const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
    if (viList.length > 0) {
        const vi = viList[0];
        const langs = vi.getAllLanguagesForStringValues();
        const lang = langs.length > 0 ? langs[0] : { lang: 1033, codepage: 1200 };
        const productName = appInfo.productName || 'Environment Variables Manager';
        vi.setStringValues(lang, {
            ProductName: productName,
            FileDescription: productName,
            InternalName: appInfo.name || 'env-vars-manager',
            OriginalFilename: `${appInfo.productFilename || productName}.exe`
        });
        vi.outputToResourceEntries(res.entries);
    }

    res.outputResource(exe);
    const updatedBuf = Buffer.from(exe.generate());
    fs.writeFileSync(exePath, updatedBuf);
    console.log(`[afterPack] Embedded custom icon and metadata into ${path.basename(exePath)}.`);
}

function disableRunAsNodeFuse(exePath) {
    const buf = fs.readFileSync(exePath);
    const idx = buf.indexOf(FUSE_SENTINEL);
    if (idx === -1) {
        console.warn('[afterPack] Electron fuse sentinel not found; skipping.');
        return;
    }

    const version = buf[idx + FUSE_SENTINEL.length];
    const count = buf[idx + FUSE_SENTINEL.length + 1];
    const runAsNodeOffset = idx + FUSE_SENTINEL.length + 2;

    if (version !== 1 || count < 1) {
        console.warn(`[afterPack] Unexpected fuse header (v${version}, count=${count}); skipping.`);
        return;
    }

    if (buf[runAsNodeOffset] === 0x31) { // '1'
        buf[runAsNodeOffset] = 0x30;     // '0'
        fs.writeFileSync(exePath, buf);
        console.log(`[afterPack] Disabled RunAsNode fuse in ${path.basename(exePath)} (safe against ELECTRON_RUN_AS_NODE).`);
    } else {
        console.log(`[afterPack] RunAsNode fuse already disabled in ${path.basename(exePath)}.`);
    }
}

exports.default = async function afterPack(context) {
    const { appOutDir, electronPlatformName, packager } = context;
    const productFilename = packager.appInfo.productFilename;
    const projectDir = packager.projectDir;

    let exePath;
    if (electronPlatformName === 'win32') {
        exePath = path.join(appOutDir, `${productFilename}.exe`);
    } else if (electronPlatformName === 'linux') {
        exePath = path.join(appOutDir, productFilename);
    } else if (electronPlatformName === 'darwin') {
        exePath = path.join(appOutDir, `${productFilename}.app`, 'Contents', 'MacOS', productFilename);
    } else {
        return;
    }

    if (!fs.existsSync(exePath)) {
        console.warn(`[afterPack] Executable not found at ${exePath}; skipping.`);
        return;
    }

    if (electronPlatformName === 'win32') {
        embedWindowsIconAndMetadata(exePath, projectDir, packager.appInfo);
    }

    disableRunAsNodeFuse(exePath);
};
