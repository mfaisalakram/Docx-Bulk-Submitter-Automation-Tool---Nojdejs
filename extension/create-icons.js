/**
 * create-icons.js
 * Run with:  node create-icons.js
 *
 * Generates icon16.png, icon48.png, icon128.png as solid blue squares
 * using only Node.js built-ins (no npm packages needed).
 *
 * PNG format:
 *   Signature (8 bytes) + IHDR chunk + IDAT chunk (zlib-compressed rows) + IEND
 *   Each pixel row is prefixed with a filter byte (0x00 = None).
 *   Colour: RGB #003366 (R=0, G=51, B=102)
 */

const zlib = require('zlib');
const fs   = require('fs');
const path = require('path');

const BLUE = { r: 0x00, g: 0x33, b: 0x66 };

function uint32BE(n) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(n, 0);
  return b;
}

function makePngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len       = uint32BE(data.length);
  // CRC covers type + data
  const crcInput  = Buffer.concat([typeBytes, data]);
  const crc       = crc32(crcInput);
  return Buffer.concat([len, typeBytes, data, uint32BE(crc)]);
}

// Simple CRC-32 (as per PNG spec)
function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function generatePng(size) {
  // PNG signature
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

  // IHDR: width, height, bit depth (8), color type (2=RGB), compression, filter, interlace
  const ihdrData = Buffer.allocUnsafe(13);
  ihdrData.writeUInt32BE(size, 0);
  ihdrData.writeUInt32BE(size, 4);
  ihdrData[8]  = 8; // bit depth
  ihdrData[9]  = 2; // color type: truecolor RGB
  ihdrData[10] = 0; // compression method
  ihdrData[11] = 0; // filter method
  ihdrData[12] = 0; // interlace method

  // Image data: one row = filter byte (0) + size * 3 bytes (RGB)
  const rowBytes = 1 + size * 3;
  const rawData  = Buffer.allocUnsafe(size * rowBytes);
  for (let y = 0; y < size; y++) {
    const offset = y * rowBytes;
    rawData[offset] = 0; // filter byte: None
    for (let x = 0; x < size; x++) {
      rawData[offset + 1 + x * 3 + 0] = BLUE.r;
      rawData[offset + 1 + x * 3 + 1] = BLUE.g;
      rawData[offset + 1 + x * 3 + 2] = BLUE.b;
    }
  }

  const compressedData = zlib.deflateSync(rawData);

  const ihdr = makePngChunk('IHDR', ihdrData);
  const idat = makePngChunk('IDAT', compressedData);
  const iend = makePngChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([sig, ihdr, idat, iend]);
}

[16, 48, 128].forEach(size => {
  const filename = path.join(__dirname, `icon${size}.png`);
  fs.writeFileSync(filename, generatePng(size));
  console.log(`Created ${filename}`);
});
