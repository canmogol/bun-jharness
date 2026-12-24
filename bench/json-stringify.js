const rows = [];
for (let i = 0; i < 44000; i++) rows.push({id: i, name: 'Widget "large"', tags: ['a', 'b', 'c'], price: 12.5, stock: {berlin: 3, paris: 0}, ok: true});
JSON.stringify(rows).length
