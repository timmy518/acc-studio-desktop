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
