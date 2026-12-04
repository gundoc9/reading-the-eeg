#!/bin/bash
# usage: run_gates.sh <app source> <reference engine> [theme gates file]  — every suite against that source (v32: gates8 and the v32 theme gates)
APP=$(readlink -f "$1"); ENG=$(readlink -f "$2"); TG=${3:-/home/claude/v31/theme_gates_v32.py}; HERE=/home/claude/v31; G=$HERE/_g
rm -rf $G; mkdir -p $G /home/claude/src
cp $APP $G/app2.jsx; cp $APP /home/claude/src/app2.jsx; cp $HERE/work/build_html_v32.py /home/claude/src/build_html.py
cp $HERE/app2.tsx /tmp/app_before.jsx          # v30, the live version
cp $ENG $G/engine.mjs; cp $ENG /home/claude/src/engine.mjs
for f in gates gates2 gates3 gates4 gates5 gates6 gates7 gates8; do cp $HERE/$f.js $G/$f.mjs; done
cp $HERE/content_gates.cjs $HERE/smoke.cjs $G/
cd $G
T=0; F=0
for f in gates gates2 gates3 gates4 gates5 gates6 gates7 gates8; do
  node $f.mjs > $f.out 2>&1; o=$(grep -c '^  ok' $f.out); x=$(grep -c 'FAIL' $f.out); T=$((T+o)); F=$((F+x)); echo "$f: ok $o FAIL $x"; grep 'FAIL' $f.out | head -5
done
node content_gates.cjs > content.out 2>&1; o=$(grep -c '^  ok' content.out); x=$(grep -c 'FAIL' content.out); T=$((T+o)); F=$((F+x)); echo "content: ok $o FAIL $x"; grep 'FAIL' content.out | head -12
node smoke.cjs > smoke.out 2>&1; echo "smoke: $(grep -v '^$' smoke.out | tail -1)"; grep -i 'FAIL ' smoke.out | head -12
python3 $TG > theme.out 2>&1; o=$(grep -c 'PASS' theme.out); x=$(grep -c 'FAIL' theme.out); T=$((T+o)); F=$((F+x)); echo "theme: PASS $o FAIL $x"; grep 'FAIL\|Error\|Traceback' theme.out | cut -c1-330 | head -12
echo "TOTAL (signal + content + theme): pass $T fail $F"
