const row = {id: 4711, name: 'Widget "large"', tags: ['a', 'b', 'c'], price: 12.5, stock: {berlin: 3, paris: 0}, ok: true};
const json = '[' + Array.from({length: Math.ceil(5e6 / JSON.stringify(row).length)}, () => JSON.stringify(row)).join(',') + ']';
JSON.parse(json).length + ' ' + json.length
