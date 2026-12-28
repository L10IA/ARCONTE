// Creates a NEW, empty 32 MiB MBR/FAT16 raw disk image for the disposable VM.
// It never opens a device or an existing file. Convert with VBoxManage
// convertfromraw <image> <new.vdi> --format VDI, then attach to the lab VM.
// BPB/FAT layout: Microsoft FAT Specification (2005), sections 3 and 4:
// https://www.scs.stanford.edu/~zyedidia/docs/_other/fat.pdf
const fs = require('node:fs');
const path = require('node:path');
const output = process.argv[2];
if (!output || path.extname(output).toLowerCase() !== '.img') throw new Error('Pass a new .img file path');
const sectors = 65536;
const start = 2048;
const volume = sectors - start;
const fatSectors = Math.ceil((volume - 33) / 514);
const clusters = Math.floor((volume - 1 - 2 * fatSectors - 32) / 2);
if (clusters < 4085 || clusters >= 65525 || fatSectors * 256 < clusters + 2) throw new Error('Invalid FAT16 geometry');
const mbr = Buffer.alloc(512);
mbr.writeUInt32LE(0xa7c0e101, 440);
mbr[446 + 1] = 254; mbr[446 + 2] = 255; mbr[446 + 3] = 255;
mbr[446 + 4] = 0x06;
mbr[446 + 5] = 254; mbr[446 + 6] = 255; mbr[446 + 7] = 255;
mbr.writeUInt32LE(start, 446 + 8);
mbr.writeUInt32LE(volume, 446 + 12);
mbr.writeUInt16LE(0xaa55, 510);
const boot = Buffer.alloc(512);
boot.set([0xeb, 0x3c, 0x90]);
boot.write('MSWIN4.1', 3, 'ascii');
boot.writeUInt16LE(512, 11);
boot[13] = 2;
boot.writeUInt16LE(1, 14);
boot[16] = 2;
boot.writeUInt16LE(512, 17);
boot.writeUInt16LE(volume, 19);
boot[21] = 0xf8;
boot.writeUInt16LE(fatSectors, 22);
boot.writeUInt16LE(63, 24);
boot.writeUInt16LE(255, 26);
boot.writeUInt32LE(start, 28);
boot[36] = 0x80;
boot[38] = 0x29;
boot.writeUInt32LE(0xa7c0e101, 39);
boot.write('ARCONTE_QA ', 43, 'ascii');
boot.write('FAT16   ', 54, 'ascii');
boot.set([0xf4, 0xeb, 0xfd], 62);
boot.writeUInt16LE(0xaa55, 510);
const fat = Buffer.alloc(fatSectors * 512);
fat.writeUInt16LE(0xfff8, 0); fat.writeUInt16LE(0xffff, 2);
const root = Buffer.alloc(32 * 512);
root.write('ARCONTE_QA ', 0, 'ascii'); root[11] = 8;
const fd = fs.openSync(output, 'wx');
try {
  fs.ftruncateSync(fd, sectors * 512);
  for (const [buffer, offset] of [[mbr, 0], [boot, start * 512],
    [fat, (start + 1) * 512], [fat, (start + 1 + fatSectors) * 512],
    [root, (start + 1 + 2 * fatSectors) * 512]]) {
    fs.writeSync(fd, buffer, 0, buffer.length, offset);
  }
} finally { fs.closeSync(fd); }
console.log(JSON.stringify({ image: path.resolve(output), bytes: sectors * 512, clusters, fatSectors }));
