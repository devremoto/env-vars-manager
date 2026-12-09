const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j++) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;  // bit depth
    ihdr[9] = 6;  // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const raw = Buffer.alloc(height * (1 + width * 4));
    for (let y = 0; y < height; y++) {
        const rowStart = y * (1 + width * 4);
        raw[rowStart] = 0;
        rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
    }

    const compressed = zlib.deflateSync(raw, { level: 9 });
    return Buffer.concat([
        sig,
        makeChunk('IHDR', ihdr),
        makeChunk('IDAT', compressed),
        makeChunk('IEND', Buffer.alloc(0))
    ]);
}

/**
 * Encodes RGBA pixels into standard Windows ICO 32-bit BMP/DIB format
 * (40-byte BITMAPINFOHEADER + bottom-up BGRA XOR bitmap + 1bpp AND mask).
 * Required for 100% compatibility with Windows Jump Lists, Explorer, and LoadIcon at <= 64px.
 */
function encodeBmpDib(width, height, rgba) {
    const xorSize = width * height * 4;
    const andRowBytes = Math.ceil(width / 32) * 4;
    const andSize = andRowBytes * height;

    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0);          // biSize
    header.writeInt32LE(width, 4);        // biWidth
    header.writeInt32LE(height * 2, 8);   // biHeight (XOR + AND)
    header.writeUInt16LE(1, 12);          // biPlanes
    header.writeUInt16LE(32, 14);         // biBitCount
    header.writeUInt32LE(0, 16);          // biCompression (BI_RGB)
    header.writeUInt32LE(xorSize + andSize, 20); // biSizeImage

    const xorBuf = Buffer.alloc(xorSize);
    const andBuf = Buffer.alloc(andSize);

    for (let y = 0; y < height; y++) {
        const dstY = height - 1 - y; // bottom-up
        for (let x = 0; x < width; x++) {
            const srcIdx = (y * width + x) * 4;
            const dstIdx = (dstY * width + x) * 4;
            const r = rgba[srcIdx];
            const g = rgba[srcIdx + 1];
            const b = rgba[srcIdx + 2];
            const a = rgba[srcIdx + 3];

            xorBuf[dstIdx] = b;
            xorBuf[dstIdx + 1] = g;
            xorBuf[dstIdx + 2] = r;
            xorBuf[dstIdx + 3] = a;

            if (a < 128) {
                const maskByteIdx = dstY * andRowBytes + (x >> 3);
                andBuf[maskByteIdx] |= (0x80 >> (x & 7));
            }
        }
    }

    return Buffer.concat([header, xorBuf, andBuf]);
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function sdRoundedBox(px, py, bx, by, r) {
    const qx = Math.abs(px) - bx + r;
    const qy = Math.abs(py) - by + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
    const pax = px - ax, pay = py - ay;
    const bax = bx - ax, bay = by - ay;
    const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
    return Math.hypot(pax - bax * h, pay - bay * h);
}

function renderRgba(size) {
    const rgba = Buffer.alloc(size * size * 4);
    const aa = 1.5 / size;

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const nx = ((x + 0.5) / size) * 2 - 1;
            const ny = ((y + 0.5) / size) * 2 - 1;

            const dCard = sdRoundedBox(nx, ny, 0.88, 0.88, 0.28);
            const alphaCard = clamp(0.5 - dCard / (aa * 2), 0, 1);

            if (alphaCard <= 0) continue;

            const gradT = clamp((nx + ny + 2) / 4, 0, 1);
            let r = lerp(24, 13, gradT);
            let g = lerp(24, 14, gradT);
            let b = lerp(52, 32, gradT);

            const glowDist = Math.hypot(nx + 0.35, ny + 0.4);
            const glow = Math.max(0, 1 - glowDist * 0.85);
            r += glow * glow * 55;
            g += glow * glow * 42;
            b += glow * glow * 125;

            const dBorder = Math.abs(dCard + 0.03) - 0.018;
            const borderAlpha = clamp(0.5 - dBorder / (aa * 2), 0, 1) * 0.55;
            r = lerp(r, 124, borderAlpha);
            g = lerp(g, 106, borderAlpha);
            b = lerp(b, 255, borderAlpha);

            const stroke = 0.085;
            const dChev1 = sdSegment(nx, ny, -0.48, -0.34, -0.14, 0.0) - stroke;
            const dChev2 = sdSegment(nx, ny, -0.14, 0.0, -0.48, 0.34) - stroke;
            const dChev = Math.min(dChev1, dChev2);
            const chevAlpha = clamp(0.5 - dChev / (aa * 2), 0, 1);

            const dBar1 = sdRoundedBox(nx - 0.24, ny + 0.28, 0.28, 0.075, 0.07);
            const dBar2 = sdRoundedBox(nx - 0.28, ny, 0.24, 0.075, 0.07);
            const dBar3 = sdRoundedBox(nx - 0.20, ny - 0.28, 0.32, 0.075, 0.07);
            const bar1A = clamp(0.5 - dBar1 / (aa * 2), 0, 1);
            const bar2A = clamp(0.5 - dBar2 / (aa * 2), 0, 1);
            const bar3A = clamp(0.5 - dBar3 / (aa * 2), 0, 1);

            r = lerp(r, 248, chevAlpha);
            g = lerp(g, 250, chevAlpha);
            b = lerp(b, 255, chevAlpha);

            r = lerp(r, 124, bar1A);
            g = lerp(g, 106, bar1A);
            b = lerp(b, 255, bar1A);

            r = lerp(r, 74, bar2A);
            g = lerp(g, 222, bar2A);
            b = lerp(b, 128, bar2A);

            r = lerp(r, 167, bar3A);
            g = lerp(g, 139, bar3A);
            b = lerp(b, 250, bar3A);

            const idx = (y * size + x) * 4;
            rgba[idx] = clamp(Math.round(r), 0, 255);
            rgba[idx + 1] = clamp(Math.round(g), 0, 255);
            rgba[idx + 2] = clamp(Math.round(b), 0, 255);
            rgba[idx + 3] = clamp(Math.round(alphaCard * 255), 0, 255);
        }
    }
    return rgba;
}

function createIco(entries) {
    const count = entries.length;
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(count, 4);

    const dirEntries = [];
    let offset = 6 + count * 16;

    for (const { size, data } of entries) {
        const entry = Buffer.alloc(16);
        entry[0] = size >= 256 ? 0 : size;
        entry[1] = size >= 256 ? 0 : size;
        entry[2] = 0;
        entry[3] = 0;
        entry.writeUInt16LE(1, 4);
        entry.writeUInt16LE(32, 6);
        entry.writeUInt32LE(data.length, 8);
        entry.writeUInt32LE(offset, 12);
        dirEntries.push(entry);
        offset += data.length;
    }

    return Buffer.concat([header, ...dirEntries, ...entries.map(e => e.data)]);
}

const buildDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(buildDir, { recursive: true });

// Standard Windows ICO layout: BMP/DIB for 16, 32, 48, 64 and PNG for 256
const icoEntries = [16, 32, 48, 64, 256].map(size => {
    const rgba = renderRgba(size);
    const data = size === 256 ? encodePng(size, size, rgba) : encodeBmpDib(size, size, rgba);
    return { size, data };
});

// 512x512 PNG for macOS (.icns auto-conversion) and Linux HiDPI icons
const png512 = encodePng(512, 512, renderRgba(512));
fs.writeFileSync(path.join(buildDir, 'icon.png'), png512);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), createIco(icoEntries));

console.log('Generated build/icon.png (512x512) and build/icon.ico (BMP/DIB 16/32/48/64 + PNG 256).');
