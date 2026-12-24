const line = 'GET /shop/item/4711?ref=mail 200 12ms user=ann@example.com id=af31-9c\n';
const text = line.repeat(Math.ceil(5e6 / line.length));
let n = 0;
for (const m of text.matchAll(/user=([\w.]+)@([\w.]+) id=([0-9a-f]+)-/g)) n += m[1].length;
n + ' ' + text.replace(/\d+ms/g, 'fast').length + ' ' + text.split('\n').filter(l => /^GET .* 5\d\d /.test(l)).length
