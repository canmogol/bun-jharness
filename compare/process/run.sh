#!/usr/bin/env bash
# Compares the port's rules for child processes with JHarness's own Java classes on random questions:
#   compare/process/run.sh JHARNESS_SOURCE OUT [SEED] [SIZE]
# Needs a JDK 25 and Jackson's three jars in ~/.m2 (building JHarness puts them there), or in the JACKSON variable.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); src=$(cd "$1" && pwd); out=$2; shift 2
jar() { find ~/.m2/repository/com/fasterxml/jackson/core/"$1" -name "$1-*.jar" | sort -V | tail -1; }
cp=${JACKSON:-$(jar jackson-core):$(jar jackson-databind):$(jar jackson-annotations)}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
if [ ! "$out/classes/dev/jharness/process/Answers.class" -nt "$here/Answers.java" ]; then
  # Only what the questions reach: some of the rest needs more libraries.
  roots=$(printf "$src/jharness-%s/src/main/java:" events config security net process)
  javac -nowarn -proc:none -implicit:class -cp "$cp" -sourcepath "$roots" -d "$out/classes" "$here/Answers.java"
fi
bun "$here/compare.ts" "$out" "$@"
java -cp "$out/classes:$cp" dev.jharness.process.Answers "$out/questions.json" "$out/java"
rm -rf "$(cat "$out/tmp")" 2>/dev/null || { chmod -R u+rwx "$(cat "$out/tmp")"; rm -rf "$(cat "$out/tmp")"; }
bun "$here/differ.ts" "$out"
