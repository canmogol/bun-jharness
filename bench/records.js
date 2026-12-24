// Ordinary agent work: build records, group them in a Map, sort, and join a report.
const rows = [];
for (let i = 0; i < 100000; i++) rows.push({id: i, team: 't' + (i * 7919) % 97, ms: (i * 104729) % 5003});
const by = new Map();
for (const r of rows) { const g = by.get(r.team) || {n: 0, ms: 0, max: 0}; g.n++; g.ms += r.ms; g.max = Math.max(g.max, r.ms); by.set(r.team, g); }
rows.sort((a, b) => b.ms - a.ms || a.id - b.id);
[...by].sort((a, b) => a[0].localeCompare(b[0])).map(([k, g]) => `${k}: ${g.n} ${(g.ms / g.n).toFixed(1)} ${g.max}`).join('\n').length + rows[0].id
