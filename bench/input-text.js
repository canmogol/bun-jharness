// The 5 MB text the text cases start from, and nothing else: their fixed cost.
const line = 'GET /shop/item/4711?ref=mail 200 12ms user=ann@example.com id=af31-9c\n';
const text = line.repeat(Math.ceil(5e6 / line.length));
text.length
