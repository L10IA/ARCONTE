/* CSV to compact JSON. Every input value remains a string. */
#include "forge-local.h"

enum { MAX_COLUMNS = 128, MAX_HEADER = 256, MAX_ROWS = 4096 };
typedef struct { u32 begin, end; } Field;
static Field headers[MAX_COLUMNS];
static u32 written;

/* A field is a bounded slice of the input excluding its exterior quotes.
   Return 1 for a comma, 0 for the end of a record or a negative error. */
static int read_field(u32 *cursor, u32 length, Field *field) {
    u32 p = *cursor;
    if (p < length && input[p] == '"') {
        field->begin = ++p;
        for (;;) {
            if (p == length) return INVALID_CSV;
            if (input[p++] != '"') continue;
            if (p == length || input[p] != '"') break;
            ++p;
        }
        field->end = p - 1;
    } else {
        field->begin = p;
        while (p < length && input[p] != ',' && input[p] != '\r' && input[p] != '\n') {
            if (input[p++] == '"') return INVALID_CSV;
        }
        field->end = p;
    }
    int more = 0;
    if (p < length) {
        byte separator = input[p++];
        if (separator == ',') more = 1;
        else if (separator == '\r') {
            if (p < length && input[p] == '\n') ++p;
        } else if (separator != '\n') return INVALID_CSV;
    }
    *cursor = p;
    return more;
}

static byte fold(byte c) {
    return c >= 'A' && c <= 'Z' ? c + ('a' - 'A') : c;
}

/* Quotes inside a header have a unique representation as a doubled pair.
   Reject empty names, control characters and duplicates by ASCII case. */
static int check_header(u32 index) {
    Field f = headers[index];
    u32 size = f.end - f.begin;
    if (size > MAX_HEADER) return TABLE_LIMIT;
    int content = 0;
    for (u32 i = f.begin; i < f.end; ++i) {
        if (input[i] < 32 || input[i] == 127) return INVALID_HEADER;
        if (input[i] != ' ') content = 1;
    }
    if (!content) return INVALID_HEADER;
    for (u32 i = 0; i < index; ++i) {
        Field prev = headers[i];
        if (prev.end - prev.begin != size) continue;
        u32 j = 0;
        while (j < size && fold(input[prev.begin+j]) == fold(input[f.begin+j])) ++j;
        if (j == size) return INVALID_HEADER;
    }
    return 0;
}

/* Stop on the first failed write. The caller only reads a positive result. */
#define PUT(c) do { if (written >= BYTE_LIMIT) return OUTPUT_LIMIT; output[written++] = (c); } while (0)

static int emit_string(Field field) {
    static const byte hex[] = "0123456789abcdef";
    PUT('"');
    for (u32 i = field.begin; i < field.end; ++i) {
        byte c = input[i];
        if (c == '"' || c == '\\') {
            PUT('\\');
            PUT(c);
            if (c == '"') ++i; /* The parser validated each escaped quote. */
        } else if (c < 32) {
            PUT('\\'); PUT('u'); PUT('0'); PUT('0');
            PUT(hex[c >> 4]); PUT(hex[c & 15]);
        } else {
            PUT(c);
        }
    }
    PUT('"');
    return 0;
}

int run(u32 length) {
    int status = validate(length);
    if (status != 0) return status;
    written = 0;
    u32 pos = (length >= 3 && input[0] == 0xef && input[1] == 0xbb && input[2] == 0xbf) ? 3 : 0;
    u32 cols = 0, rows = 0;
    int more;
    do {
        if (cols == MAX_COLUMNS) return TABLE_LIMIT;
        more = read_field(&pos, length, &headers[cols]);
        if (more < 0) return more;
        status = check_header(cols++);
        if (status != 0) return status;
    } while (more);
    if (pos == length) return INVALID_CSV;

    PUT('[');
    while (pos < length) {
        if (rows == MAX_ROWS) return TABLE_LIMIT;
        if (rows++) PUT(',');
        PUT('{');
        for (u32 col = 0; col < cols; ++col) {
            Field value;
            more = read_field(&pos, length, &value);
            if (more < 0 || more != (col+1 < cols)) return INVALID_CSV;
            if (col) PUT(',');
            if (emit_string(headers[col]) < 0) return OUTPUT_LIMIT;
            PUT(':');
            if (emit_string(value) < 0) return OUTPUT_LIMIT;
        }
        PUT('}');
    }
    PUT(']');
    return (int)written;
}
