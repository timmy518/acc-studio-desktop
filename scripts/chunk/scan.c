// Compile with scripts/build-chunk.js. No imports, host pointers or dynamic allocation.
#include <stdint.h>

#define MIN_BYTES (64u * 1024)
#define MAX_BYTES (512u * 1024)

uint8_t data[2 * MAX_BYTES];
uint32_t gear[256];

// The caller supplies one complete candidate (at most MAX_BYTES).
// Only the low 17 bits affect a cut. At the first possible cut all
// contributions before the preceding 17 bytes have shifted out.
uint32_t next(uint32_t start, uint32_t limit) {
    if (limit - start < MIN_BYTES) return limit;
    uint32_t i = start + MIN_BYTES - 17;
    uint32_t roll = 0;
    for (; i < start + MIN_BYTES - 1; ++i)
        roll = (roll << 1) + gear[data[i]];
    for (; i < limit; ++i) {
        roll = (roll << 1) + gear[data[i]];
        if ((roll & 0x1ffff) == 0) return i + 1;
    }
    return limit;
}

// Check every offset, including matches across histogram boundaries. Keep the
// dictionary for the entire chunk. A sparse sample can miss an odd period or
// a compressible island. Be conservative even with short (3-byte) matches.
// The thresholds below only choose a compression level. In 16 KiB of
// uniform data, a 32K-slot table sees about 32 matching triples once
// warm, and well under one matching quad. Keep a single unlikely block
// (including a short final block) on level 1.
static uint32_t recent[32768];
static uint16_t counts[256];

uint32_t incompressible(uint32_t start, uint32_t limit) {
    if (limit - start < MIN_BYTES) return 0;
    __builtin_memset(recent, 0, sizeof recent);
    for (uint32_t i = start; i < limit;) {
        // Keep a short final block separate: mixing it with the previous
        // histogram could hide a highly compressible DEFLATE tail.
        uint32_t n = limit - i < 16384 ? limit - i : 16384;
        uint32_t end = i + n;
        uint32_t stop = end > limit - 3 ? limit - 3 : end;
        __builtin_memset(counts, 0, sizeof counts);
        uint32_t triples = 0, quads = 0;
        // Stop early on text and repeats without branching on each byte.
        while (i < stop) {
            uint32_t check = stop - i > 1024 ? i + 1024 : stop;
            for (; i < check; ++i) {
                uint32_t word;
                __builtin_memcpy(&word, data + i, sizeof word); // little-endian Wasm
                ++counts[word & 255];
                uint32_t slot = ((word & 0xffffff) * 0x9e3779b1u) >> 17;
                uint32_t diff = recent[slot] ^ word;
                recent[slot] = word;
                triples += (diff & 0xffffff) == 0;
                quads += diff == 0;
            }
            if (quads > 4 || triples > 60) return 0;
        }
        for (; i < end; ++i) ++counts[data[i]];
        // Pearson chi-square for uniform bytes: 256 * sum(count^2) / n - n.
        uint32_t sum = 0, missing = 0;
        for (uint32_t j = 0; j < 256; ++j) {
            // Missing or scarce symbols can still yield short Huffman
            // codes on an otherwise very evenly distributed block.
            if (n == 16384 && counts[j] < 24) return 0;
            missing += counts[j] == 0;
            sum += counts[j] * counts[j];
        }
        // The expected n * missing for uniform bytes peaks near
        // 256^2 / e. This also catches a reduced alphabet in a short tail.
        if (missing * n > 28672 || sum > (n * (n + 380)) / 256) return 0;
    }
    return 1;
}
