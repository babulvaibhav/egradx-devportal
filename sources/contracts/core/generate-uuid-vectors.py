"""Writes contracts/test-vectors/uuid-parse.json: how a path or query UUID is read.

Java is the reference: Spring converts a @PathVariable or @RequestParam UUID with StringToUUIDConverter, which is
java.util.UUID.fromString (Java 21) after String.trim, and null for a value without text. sdks/java/egradx-core's
EgradxUuidParseContractTest checks every case, the digit table and the whitespace table against the JDK and Spring;
when they disagree with this script, Java decides and this script is fixed. Then:

    .venv/Scripts/python.exe contracts/core/generate-uuid-vectors.py
    mvn -f sdks/java/pom.xml -pl egradx-core -am clean test

No SDK's tests read this script; Node and Python check the JSON file with their own code.
"""
import json, pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1] / "test-vectors"

# Character.digit(char, 16) >= 0 for exactly these UTF-16 code units (Java 21, Unicode 15): [first, last, value of first].
DIGITS = [[0x30, 0x39, 0], [0x41, 0x46, 10], [0x61, 0x66, 10]] + [[z, z + 9, 0] for z in (
    0x0660, 0x06F0, 0x07C0, 0x0966, 0x09E6, 0x0A66, 0x0AE6, 0x0B66, 0x0BE6, 0x0C66, 0x0CE6, 0x0D66, 0x0DE6, 0x0E50, 0x0ED0,
    0x0F20, 0x1040, 0x1090, 0x17E0, 0x1810, 0x1946, 0x19D0, 0x1A80, 0x1A90, 0x1B50, 0x1BB0, 0x1C40, 0x1C50, 0xA620, 0xA8D0,
    0xA900, 0xA9D0, 0xA9F0, 0xAA50, 0xABF0, 0xFF10)] + [[0xFF21, 0xFF26, 10], [0xFF41, 0xFF46, 10]]
# Character.isWhitespace for exactly these code points: [first, last].
WHITESPACE = [[0x09, 0x0D], [0x1C, 0x20], [0x1680, 0x1680], [0x2000, 0x2006], [0x2008, 0x200A], [0x2028, 0x2029],
              [0x205F, 0x205F], [0x3000, 0x3000]]
MASKS = (32, 16, 16, 16, 48)
LONG_MAX = (1 << 63) - 1

def digit(ch):
    c = ord(ch)
    for first, last, value in DIGITS:
        if first <= c <= last:
            return value + c - first
    return -1

def from_string(text):
    """java.util.UUID.fromString: the canonical form, or None where it throws."""
    if len(text.encode("utf-16-le")) // 2 > 36:
        return None
    parts = text.split("-")
    if len(parts) != 5:
        return None
    values = []
    for part, bits in zip(parts, MASKS):
        i = 1 if part[:1] == "+" else 0  # Long.parseLong: one leading sign; '-' can't occur inside a part
        if part[:1] and part[0] < "0" and part[0] != "+":
            return None
        if i >= len(part):
            return None
        value = 0
        for ch in part[i:]:
            d = digit(ch)
            if d < 0:
                return None
            value = value * 16 + d
            if value > LONG_MAX:
                return None
        values.append(value & ((1 << bits) - 1))
    h = "%08x%04x%04x%04x%012x" % tuple(values)
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"

def is_whitespace(ch):
    return any(a <= ord(ch) <= b for a, b in WHITESPACE)

def convert(text):
    """Spring's StringToUUIDConverter: null without text (Character.isWhitespace), else fromString(String.trim())."""
    if all(is_whitespace(ch) for ch in text):
        return {"outcome": "null"}
    start, end = 0, len(text)
    while start < end and text[start] <= " ":
        start += 1
    while end > start and text[end - 1] <= " ":
        end -= 1
    parsed = from_string(text[start:end])
    return {"outcome": "invalid"} if parsed is None else {"outcome": "uuid", "uuid": parsed}

R = "6f1c2a4e-9b0d-4c7e-8a35-2d4f6b8e1c90"
from_cases = [
    ("canonical", R),
    ("capitals are read and written lower case", R.upper()),
    ("mixed case", "6f1C2a4E-9B0d-4c7e-8A35-2d4F6b8e1C90"),
    ("all ones in the 8-4-4-4-12 form", "ffffffff-ffff-ffff-ffff-ffffffffffff"),
    ("short parts are padded", "1-1-1-1-1"),
    ("zeros", "0-0-0-0-0"),
    ("letters", "a-b-c-d-e"),
    ("capital letters", "A-B-C-D-E"),
    ("a leading plus", "+1-1-1-1-1"),
    ("leading pluses on several parts", "1-+1-1-1-+1"),
    ("a plus in the 36-character form", "+0000000-0000-0000-0000-000000000000"),
    ("a last part one digit short", R[:-1]),
    ("a first part too long keeps its low 32 bits", "123456789-1-1-1-1"),
    ("a middle part too long keeps its low 16 bits", "1-12345-1-1-1"),
    ("a last part too long keeps its low 48 bits", "1-1-1-1-1234567890123"),
    ("the largest long in a part", "7fffffffffffffff-1-1-1-1"),
    ("leading zeros beyond a long", "00000000000000000000001-1-1-1-1"),
    ("Arabic-Indic digit one", "١-1-1-1-1"),
    ("Devanagari and Thai digits", "०१-๑-1-1-1"),
    ("Tibetan digit zero", "༠-1-1-1-1"),
    ("fullwidth digit one", "１-1-1-1-1"),
    ("fullwidth capital A", "Ａ-1-1-1-1"),
    ("fullwidth small a", "ａ-1-1-1-1"),
    ("a part beyond a long", "8000000000000000-1-1-1-1"),
    ("sixteen f's in the last part", "1-1-1-1-ffffffffffffffff"),
    ("more than 36 characters", "0" + R),
    ("braces", "{" + R + "}"),
    ("no dashes", R.replace("-", "")),
    ("four parts", "1-1-1-1"),
    ("six parts", "1-1-1-1-1-1"),
    ("an empty part", "1--1-1-1"),
    ("an empty last part", "1-1-1-1-"),
    ("an empty first part", "-1-1-1-1"),
    ("a leading dash", "-1-1-1-1-1"),
    ("empty", ""),
    ("a lone plus", "+-1-1-1-1"),
    ("a lone plus last", "1-1-1-1-+"),
    ("two pluses", "++1-1-1-1-1"),
    ("a space before", " 1-1-1-1-1"),
    ("a space after", "1-1-1-1-1 "),
    ("g is not hex", "g-1-1-1-1"),
    ("a hex prefix", "0x1-1-1-1-1"),
    ("a bad last character", R[:-1] + "g"),
    ("a control character", "1-1-1-1-1\u0000"),
    ("fullwidth capital G", "Ｇ-1-1-1-1"),
    ("superscript two", "²-1-1-1-1"),
    ("circled digit one", "①-1-1-1-1"),
    ("a digit outside the BMP", "\U0001d7ce-1-1-1-1"),
    ("not a UUID", "not-a-uuid"),
    ("x", "x"),
]
convert_cases = [
    ("canonical", R),
    ("spaces around", " 1-1-1-1-1 "),
    ("tab and newline around", "\t1-1-1-1-1\n"),
    ("control characters around", "\u00001-1-1-1-1\u001f"),
    ("empty", ""),
    ("spaces", "   "),
    ("an em space alone is no text", " "),
    ("an em space is not trimmed", "  1-1-1-1-1"),
    ("a no-break space is text", " "),
    ("a no-break space is not trimmed", " 1-1-1-1-1"),
    ("malformed", "not-a-uuid"),
]
vector = {
    "description": "Reading a UUID from a path or query value, as Java's Spring MVC does (@PathVariable UUID, @RequestParam UUID). 'fromString': java.util.UUID.fromString (Java 21): at most 36 UTF-16 code units; exactly four '-', so five parts; each part Long.parseLong(part, 16): one optional leading '+', then at least one digit, a digit being any UTF-16 code unit in 'digits' (Character.digit(c, 16) >= 0: ASCII and fullwidth 0-9 a-f A-F and the other Unicode decimal digits of the BMP), the value at most 2^63-1; then each part keeps its low 32, 16, 16, 16 and 48 bits. 'uuid' is the canonical lower-case 8-4-4-4-12 form, null where Java refuses it. 'convert': Spring's StringToUUIDConverter before that: a value with no character outside 'whitespace' (Character.isWhitespace) is null (a required value is then 'present but converted to null', an optional one absent), else it is String.trim()med (every code unit up to U+0020 at either end) and read by fromString: outcome 'uuid', 'null' or 'invalid' (400 \"Invalid value for '<name>': <value as sent>\"). 'digits': [first, last, value of first] code points; 'whitespace': [first, last].",
    "digits": DIGITS,
    "whitespace": WHITESPACE,
    "fromString": [{"name": n, "input": i, "uuid": from_string(i)} for n, i in from_cases],
    "convert": [{"name": n, "input": i, **convert(i)} for n, i in convert_cases],
}
(ROOT / "uuid-parse.json").write_text(json.dumps(vector, indent=2) + "\n", encoding="utf-8", newline="\n")
print("wrote uuid-parse.json")
