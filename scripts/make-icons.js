// Generates favicon.ico and PWA/Apple PNG icons from the Vipul Stone Suppliers brand mark.
// Run: node scripts/make-icons.js [optional-source-logo-path]
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const root = path.join(__dirname, '..');
const srcPath = process.argv[2] || path.join(root, 'public', 'logo.png');

/** Pack multiple PNG buffers into a single multi-size .ico container. */
function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = header.length + dir.length;

  entries.forEach(({ size, png }, i) => {
    const pos = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, pos);
    dir.writeUInt8(size >= 256 ? 0 : size, pos + 1);
    dir.writeUInt8(0, pos + 2); // color palette count
    dir.writeUInt8(0, pos + 3); // reserved
    dir.writeUInt16LE(1, pos + 4); // planes
    dir.writeUInt16LE(32, pos + 6); // bpp
    dir.writeUInt32LE(png.length, pos + 8);
    dir.writeUInt32LE(offset, pos + 12);
    offset += png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

async function extractEmblem(filePath) {
  const meta = await sharp(filePath).metadata();
  const emblemHeight = Math.round(meta.height * 0.68);
  const cropped = await sharp(filePath)
    .extract({ left: 0, top: 0, width: meta.width, height: emblemHeight })
    .toBuffer();
  return sharp(cropped).trim().toBuffer();
}

async function renderSquareIcon(emblemBuf, size, { background, fillRatio }) {
  const inner = Math.round(size * fillRatio);
  const resized = await sharp(emblemBuf)
    .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();
  return sharp({
    create: { width: size, height: size, channels: 4, background },
  })
    .composite([{ input: resized, gravity: 'center' }])
    .png()
    .toBuffer();
}

async function main() {
  const emblemBuf = await extractEmblem(srcPath);
  const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
  const white = { r: 255, g: 255, b: 255, alpha: 1 };

  const icoEntries = await Promise.all(
    [16, 32, 48].map(async (size) => ({
      size,
      png: await renderSquareIcon(emblemBuf, size, { background: transparent, fillRatio: 0.92 }),
    }))
  );
  fs.writeFileSync(path.join(root, 'app', 'favicon.ico'), buildIco(icoEntries));

  const pub = path.join(root, 'public');
  fs.writeFileSync(path.join(pub, 'apple-touch-icon.png'), await renderSquareIcon(emblemBuf, 180, { background: white, fillRatio: 0.72 }));
  fs.writeFileSync(path.join(pub, 'icon-192.png'), await renderSquareIcon(emblemBuf, 192, { background: white, fillRatio: 0.72 }));
  fs.writeFileSync(path.join(pub, 'icon-512.png'), await renderSquareIcon(emblemBuf, 512, { background: white, fillRatio: 0.72 }));
  console.log('favicon.ico and PNG icons written');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
