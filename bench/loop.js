// Integer arithmetic; ROUNDS is set so that JHarness 0.0.4 takes about 2 seconds on the test machine.
function mix(n) { let h = 2166136261; for (let i = 0; i < n; i++) { h ^= i & 255; h = Math.imul(h, 16777619); h = (h << 13 | h >>> 19) ^ i; } return h >>> 0; }
let x = 0;
for (let r = 0; r < ROUNDS; r++) x = (x + mix(1e6)) % 4294967296;
x
