let n = 0;
for (let i = 0; i < 1000; i++) if (JSON.parse(api.stat('a.txt')).exists) n++;
n
