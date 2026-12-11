#!/bin/sh
# journal-count.sh — count the learning journal's motifs, for /cohorte-learn.
#
#   journal-count.sh <file-or-dir>...
#
# Reads every journal entry (`## <feature>-<R1|CI1|H1|D1…>` heading, then `- motif:`, `- severity:`,
# `- existing rule:` lines — format in <core>/pipeline/schema/learning.md) in the files given, and in the `*.md`
# files directly inside each directory given (the local journal `.claude/journal/` and the committed history
# `specs/_journal/`). A path that does not exist is skipped: an empty journal is a normal state.
#
# Prints, one line per motif, sorted by distinct features then entries (both descending):
#   motif <TAB> <motif> <TAB> features=<n> <TAB> entries=<n> <TAB> blocking=<n> <TAB> candidate=yes|no <TAB> violated=<ids|->
# then one line per convention cited as violated despite existing (an ineffective rule):
#   rule <TAB> <id> <TAB> features=<n> <TAB> entries=<n>
# A motif is a candidate when it spans >= 2 features, or when one of its entries is blocking.
# The feature of an entry is its heading id minus the last `-<letters><digits>` segment.
# Exit 0 always (2 on a usage error); the judgment (synonyms, rejected rules) stays with /cohorte-learn.

if [ "$#" -eq 0 ]; then
  echo "usage: journal-count.sh <file-or-dir>..." >&2
  exit 2
fi

files=""
for p in "$@"; do
  if [ -d "$p" ]; then
    for f in "$p"/*.md; do
      [ -f "$f" ] && files="$files
$f"
    done
  elif [ -f "$p" ]; then
    files="$files
$p"
  fi
done

[ -z "$files" ] && exit 0

printf '%s\n' "$files" | awk '
  NF == 0 { next }
  { list[++n] = $0 }
  END {
    for (i = 1; i <= n; i++) {
      file = list[i]
      id = ""
      while ((getline line < file) > 0) {
        if (line ~ /^## /) { flush(); id = substr(line, 4); sub(/[ \t]+$/, "", id); motif = ""; sev = ""; rule = ""; continue }
        if (id == "") continue
        if (line ~ /^- motif:/) motif = val(line)
        else if (line ~ /^- severity:/) sev = val(line)
        else if (line ~ /^- existing rule:/) rule = val(line)
      }
      flush(); id = ""
      close(file)
    }
    out = ""
    for (m in entries) {
      cand = (nf[m] >= 2 || blocking[m] > 0) ? "yes" : "no"
      v = (m in violated) ? violated[m] : "-"
      printf "%06d\t%06d\tmotif\t%s\tfeatures=%d\tentries=%d\tblocking=%d\tcandidate=%s\tviolated=%s\n", 999999 - nf[m], 999999 - entries[m], m, nf[m], entries[m], blocking[m] + 0, cand, v | "sort | cut -f3-"
    }
    close("sort | cut -f3-")
    for (r in rentries)
      printf "%06d\trule\t%s\tfeatures=%d\tentries=%d\n", 999999 - rnf[r], r, rnf[r], rentries[r] | "sort | cut -f2-"
    close("sort | cut -f2-")
  }
  function val(s) { sub(/^- [a-z ]+:[ \t]*/, "", s); sub(/[ \t]+$/, "", s); return s }
  function flush(   feat, ids, k, r, parts) {
    if (id == "" || motif == "") return
    motif = tolower(motif)
    feat = id
    sub(/-[A-Za-z]+[0-9]+$/, "", feat)
    entries[motif]++
    if (!((motif, feat) in seen)) { seen[motif, feat] = 1; nf[motif]++ }
    if (tolower(sev) == "blocking") blocking[motif]++
    if (rule != "" && tolower(rule) != "none") {
      k = split(rule, parts, /[ ,]+/)
      for (r = 1; r <= k; r++) {
        if (parts[r] == "") continue
        rentries[parts[r]]++
        if (!((parts[r], feat) in rseen)) { rseen[parts[r], feat] = 1; rnf[parts[r]]++ }
        if (!((motif, parts[r]) in vseen)) { vseen[motif, parts[r]] = 1; violated[motif] = (motif in violated) ? violated[motif] "," parts[r] : parts[r] }
      }
    }
    motif = ""
  }
'
exit 0
