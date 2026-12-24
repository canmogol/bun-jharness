const line = 'GET /shop/item/4711?ref=mail 200 12ms user=ann@example.com id=af31-9c\n';
const text = line.repeat(Math.ceil(5e6 / line.length));
const count = {};
for (const l of text.split('\n')) { const f = l.split(' '); count[f[2]] = (count[f[2]] || 0) + 1; }
JSON.stringify(count)
