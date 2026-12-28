/* ABI for ARCONTE's two built-in, data-only WebAssembly adapters. */
#ifndef FORGE_LOCAL_H
#define FORGE_LOCAL_H

typedef unsigned char byte;
typedef unsigned int u32;
_Static_assert(sizeof(u32) == 4, "32-bit words required");

enum {
    BYTE_LIMIT = 65536,
    INVALID_LENGTH = -1,
    INVALID_UTF8 = -2,
    INVALID_CSV = -3,
    INVALID_HEADER = -4,
    TABLE_LIMIT = -5,
    OUTPUT_LIMIT = -6
};

/* The linker places static data and the stack below byte 131072. */
static const byte *const input = (const byte *)131072;
static byte *const output = (byte *)196608;

/* Validate the whole input before copying fields or calculating the CRC.
   Reject overlong encodings, surrogates and values above U+10FFFF. */
static int validate(u32 length) {
    if (length > BYTE_LIMIT) return INVALID_LENGTH;
    for (u32 i = 0; i < length;) {
        byte c = input[i++];
        if (c <= 0x7f) continue;
        if (c < 0xc2 || c > 0xf4) return INVALID_UTF8;
        u32 count = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
        if (length - i < count) return INVALID_UTF8;
        byte first = input[i];
        if ((c == 0xe0 && first < 0xa0) || (c == 0xed && first > 0x9f) ||
            (c == 0xf0 && first < 0x90) || (c == 0xf4 && first > 0x8f)) return INVALID_UTF8;
        while (count--) {
            if ((input[i++] & 0xc0) != 0x80) return INVALID_UTF8;
        }
    }
    return 0;
}

#endif
