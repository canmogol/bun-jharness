// Checks session logs against JHarness's event schema: node scripts/schema-check.cjs LOGDIR   (needs work/ajv, see README)
const fs = require("fs"), path = require("path"), root = path.dirname(__dirname);
const Ajv = require(path.join(root, "work/ajv/node_modules/ajv"));
const schema = JSON.parse(fs.readFileSync(path.join(root, "third_party/jharness/contracts/events/events.schema.json"), "utf8"));
const check = new Ajv({strict: false, allErrors: true, validateFormats: false}).compile(schema);
const files = fs.readdirSync(process.argv[2], {recursive: true}).filter(f => f.endsWith(".jsonl"));
let n = 0, bad = {};
for (const f of files) for (const l of fs.readFileSync(path.join(process.argv[2], f), "utf8").split("\n").filter(Boolean)) {
  const e = JSON.parse(l); n++;
  if (!check(e)) (bad[e.type] ??= []).push(check.errors.filter(x => !["oneOf", "anyOf", "if"].includes(x.keyword)).slice(0, 3).map(x => x.instancePath + " " + x.message + " " + JSON.stringify(x.params)).join("; "));
}
for (const [t, l] of Object.entries(bad)) console.log("invalid", t, l.length, "times, such as:", l[0].slice(0, 400));
console.log(n + " events in " + files.length + " logs, " + Object.values(bad).flat().length + " invalid");
