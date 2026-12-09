#!/bin/bash
# usage: run_gates33.sh <folder with the repository's files> <folder holding data3 and data>
# v33: every suite against the repository's app2.tsx, in a scratch folder. data3 holds reference_v32.json and
# reference_v33.json, and data holds study_cases.json; both are kept on the author's Mac with the working files.
R=$(readlink -f "$1"); D=$(readlink -f "$2"); G=$(mktemp -d)
cp "$R/app2.tsx" "$G/app2.jsx"; cp "$R/engine.js" "$G/engine.mjs"
for f in gates gates2 gates3 gates4 gates5 gates6 gates7 gates8 gates9; do cp "$R/$f.js" "$G/$f.mjs"; done
cp "$R/content_gates.cjs" "$R/smoke.cjs" "$G/"
# gates8 names the folders of the session that wrote it; they are pointed at the folder given here
sed -i "s#/home/claude/v31/data3/#$D/data3/#; s#/home/claude/v31/data/#$D/data/#" "$G/gates8.mjs"
export REF33="$D/data3/reference_v33.json"
cd "$G"; T=0; F=0
for f in gates gates2 gates3 gates4 gates5 gates6 gates7 gates8 gates9; do
  node $f.mjs > $f.out 2>&1; o=$(grep -c '^  ok' $f.out); x=$(grep -c 'FAIL' $f.out); T=$((T+o)); F=$((F+x)); echo "$f: ok $o FAIL $x"; grep 'FAIL' $f.out | head -5
done
node content_gates.cjs > content.out 2>&1; o=$(grep -c '^  ok' content.out); x=$(grep -c 'FAIL' content.out); T=$((T+o)); F=$((F+x)); echo "content: ok $o FAIL $x"; grep 'FAIL' content.out | head -12
node smoke.cjs > smoke.out 2>&1; echo "smoke: $(grep -v '^$' smoke.out | tail -1)"; grep -i 'FAIL ' smoke.out | head -12
if [ -f "$R/app2_v32.tsx" ]; then
  python3 "$R/theme_gates_v33.py" "$R/app2_v32.tsx" "$R/app2.tsx" > theme.out 2>&1; o=$(grep -c '^PASS' theme.out); x=$(grep -c '^FAIL' theme.out); T=$((T+o)); F=$((F+x)); echo "theme: PASS $o FAIL $x"; grep '^FAIL' theme.out | head -12
else
  echo "theme: skipped (theme_gates_v33.py holds v33 against v32: put the v32 app2.tsx beside it as app2_v32.tsx)"
fi
echo "TOTAL (signal + case + Your turn + content + theme): pass $T fail $F"
