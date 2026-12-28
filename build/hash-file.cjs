// Used by installer.nsh while the installer is being compiled: writes the
// SHA-256 of a file (the uninstaller that the installer embeds) to another
// file, without a trailing newline, for NSIS to read with !define /file.
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const [, , source, output] = process.argv;
mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, createHash('sha256').update(readFileSync(source)).digest('hex').toUpperCase());