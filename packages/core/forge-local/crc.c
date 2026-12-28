/* Original implementation of CRC-32/ISO-HDLC over the exact UTF-8 bytes. */
#include "forge-local.h"

int run(u32 length) {
    int status = validate(length);
    if (status != 0) return status;
    u32 acc = 0xffffffffu;
    for (u32 i = 0; i < length; ++i) {
        acc ^= input[i];
        for (u32 bit = 0; bit < 8; ++bit)
            acc = (acc >> 1) ^ ((acc & 1) ? 0xedb88320u : 0u);
    }
    acc ^= 0xffffffffu;
    for (u32 i = 0; i < 8; ++i)
        output[i] = "0123456789ABCDEF"[(acc >> (28 - 4*i)) & 15];
    return 8;
}
