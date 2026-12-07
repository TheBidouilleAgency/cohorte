"""`ScriptFiles`: a script the agent may have written is read before it runs.

`sh x.sh`, `bash`/`zsh`/…, `source x.sh`, `./x` (or any path as the command name), `node x.js`,
`python x.py`, `perl`, `ruby`, `bun`, `deno run`, `tsx`/`ts-node`: when the file is not yet
reviewed code, its content is judged with the same rules as the command line — a shell script is
analyzed like a command (one level deeper), other languages like inline `-c`/`-e` code (the
string literals of code that starts processes are analyzed as commands; such code that also
names git, gh, cohorte or a gated command gets "ask").

"Not yet reviewed" is read from git, so it holds whatever wrote the file (Write/Edit, a
redirection, `cp`, `git apply`, a commit on the feature branch):
- in a checkout: untracked, or different from the merge-base of HEAD and the default branch
  (`origin/<default>`, else the local one) — what the feature changed, committed or not; no
  default branch to compare with ⇒ judged. A git-ignored file in a dependency folder
  (node_modules/, .venv/, vendor/, …) is dependency code: not read. Another ignored file
  (dist/x.sh) is read when it is a shell script;
- outside any checkout (/tmp/x.sh, ~/x.sh): read when modified in the last 12 hours, except
  under system folders (/usr, /bin, /opt, …);
- the machine-wide cohorte install and the gate's own files are never read: agents can't write
  there (protect.py).
"""

import os
import re
import time

from .runtime import expand_home, run_git
from .shell import is_flag_word, parse_command, ParseError, static_word
from .config import git_top_and_common
from .indirect import PROTECTED_NAME_RE, SCRIPT_INTERPS, SPAWN_RE, STRING_LIT_RE

# ── scripts written in the session ───────────────────────────────────────────
SCRIPT_MAX_BYTES = 256 * 1024
SESSION_WINDOW_S = 12 * 3600
DEPENDENCY_DIRS = {"node_modules", ".venv", "venv", ".tox", "vendor", "site-packages",
                   "__pypackages__", ".yarn", ".pnpm-store", "bower_components", ".git"}
SYSTEM_PREFIXES = ("/usr/", "/bin/", "/sbin/", "/opt/", "/nix/", "/Library/", "/System/",
                   "/Applications/", "/snap/")
SHEBANG_RE = re.compile(r"^#!\s*(\S+)(?:[ \t]+(\S+))?")


def lang_of_interp(name):
    """The language a script interpreter reads: sh, py, js, pl — or None."""
    n = os.path.basename(name).lower()
    if n.endswith(".exe"):
        n = n[:-4]
    if n in ("sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "yash", "posh"):
        return "sh"
    if re.match(r"^(python|pypy)[0-9.]*$", n):
        return "py"
    if n in ("node", "nodejs", "deno", "bun") or n in SCRIPT_INTERPS:
        return "js"
    if re.match(r"^perl[0-9.]*$", n) or n in ("ruby", "php"):
        return "pl"
    return None


class ScriptFiles(object):
    def script_status(self, p):
        """Why `p` must be read ("untracked", "changed on this branch", …), "dependency" for an
        ignored file in a dependency folder, or None when it is reviewed code (or the install)."""
        if self.ctx.in_core(p) or p in self.ctx.protected:
            return None                         # agents can't write these (self-protection)
        d = os.path.dirname(p)
        top = git_top_and_common(d)[0]
        if top is None:
            if p.startswith(SYSTEM_PREFIXES) or os.name == "nt" and "\\program files" in p.lower():
                return None
            try:
                recent = time.time() - os.path.getmtime(p) < SESSION_WINDOW_S
            except OSError:
                return None
            return "outside any checkout, modified in the last 12 hours" if recent else None
        rel = os.path.relpath(p, top)
        r = run_git(["ls-files", "--error-unmatch", "--", rel], top)
        if r is None:
            return "git can't tell whether it is reviewed code"
        if r[0] != 0:
            ig = run_git(["check-ignore", "-q", "--", rel], top)
            if ig is not None and ig[0] == 0:
                parts = set(rel.replace("\\", "/").split("/")[:-1])
                return "dependency" if parts & DEPENDENCY_DIRS else "ignored by git"
            return "untracked"
        base = self.review_base(top)
        if base is None:
            return "no default branch to compare it with"
        rr = run_git(["diff", "--quiet", base, "--", rel], top)
        if rr is not None and rr[0] == 0:
            return None
        return "changed on this branch"

    def review_base(self, top):
        """The merge-base of HEAD and the default branch (its remote copy first), cached."""
        cache = self.__dict__.setdefault("_review_bases", {})
        if top in cache:
            return cache[top]
        base = None
        for d in self.ctx.defaults():
            if any(c in d for c in "*?["):
                continue
            for ref in ("refs/remotes/origin/" + d, "refs/heads/" + d):
                r = run_git(["merge-base", "HEAD", ref], top)
                if r and r[0] == 0 and r[1].strip():
                    base = r[1].strip()
                    break
            if base:
                break
        cache[top] = base
        return base

    def judge_script(self, word, state, depth, lang, how):
        """Read the script `word` names, if it may be the agent's own, and judge its content."""
        if word.dynamic:
            t = self.known_text(word, state)
            if t is None:
                return
            word = static_word(t)
        if not word.value or (not os.path.isabs(expand_home(word.value)) and not state.cwd_known):
            return
        p = os.path.realpath(self.path_key(word, state))
        if not os.path.isfile(p):
            return
        seen = self.__dict__.setdefault("_scripts_seen", set())
        if p in seen:
            return
        seen.add(p)
        try:
            with open(p, "rb") as fh:
                head = fh.read(8192)
            size = os.path.getsize(p)
        except OSError:
            return
        if b"\0" in head:
            return                              # a binary, not a script
        if lang is None:
            m = SHEBANG_RE.match(head.decode("utf-8", "replace").split("\n", 1)[0])
            if m:
                interp = m.group(2) if os.path.basename(m.group(1)) == "env" and m.group(2) else m.group(1)
                lang = lang_of_interp(interp)
                if lang is None:
                    return                      # an interpreter the gate does not read
            else:
                lang = "sh"                     # no #!: the shell runs it
        why = self.script_status(p)
        if why is None or why == "dependency" or (why == "ignored by git" and lang != "sh"):
            return
        label = word.value
        if size > SCRIPT_MAX_BYTES:
            self.ask("%s runs `%s` (%s), too large for the gate to read (%d KB) — confirm"
                     % (how, label, why, size // 1024))
            return
        try:
            with open(p, "r", encoding="utf-8", errors="replace") as fh:
                text = fh.read()
        except OSError:
            return
        n = len(self.findings)
        if lang == "sh":
            if text.startswith("#!"):
                text = text.split("\n", 1)[1] if "\n" in text else ""
            self.analyze_text(text, state.copy(), depth + 1)
        else:
            self.script_code_check(lang, text, state, depth)
        for i in range(n, len(self.findings)):
            lv, msg = self.findings[i]
            self.findings[i] = (lv, "%s runs `%s` (%s), whose content is checked like a command: %s"
                                % (how, label, why, msg))

    INTERP_WITH_ARG = {"py": {"-W", "-X", "-Q", "-c", "-m"},
                       "js": {"-r", "--require", "--import", "--loader", "-C", "--conditions",
                              "--env-file", "--config", "-c", "--tsconfig", "--cwd"},
                       "pl": {"-I", "-M", "-e", "-E", "-r"}}

    def interp_script(self, name, args, state, depth):
        """`node x.js`, `python x.py`, `deno run x.ts`, `bun run x.ts`, `tsx x.ts`, `uv run python
        x.py` (through a runner): the script file the interpreter runs, judged when unreviewed."""
        lang = lang_of_interp(name)
        if lang is None or lang == "sh":
            return
        with_arg = self.INTERP_WITH_ARG.get(lang, set())
        k = 0
        sub_done = False
        while k < len(args):
            w = args[k]
            if w.dynamic:
                return
            v = w.value
            if v == "--":
                k += 1
                break
            if is_flag_word(w):
                if lang == "py" and (v == "-m" or v.startswith("-m") or
                                     (v.startswith("-") and not v.startswith("--") and "c" in v[1:])):
                    return                      # a module or inline code, not a file
                k += 2 if v in with_arg and "=" not in v else 1
                continue
            if name in ("deno", "bun") and not sub_done and v in ("run", "x", "test", "eval"):
                if v in ("x", "eval"):
                    return
                sub_done = True
                k += 1
                continue
            break
        if k < len(args) and not args[k].dynamic:
            self.judge_script(args[k], state, depth, lang, "`%s %s`" % (name, args[k].value))

    def script_code_check(self, lang, code, state, depth):
        """A Python/JS/Perl/Ruby file: the checks of inline code, minus the blanket "ask" for code
        that starts processes — a file that does is asked about only when it names git, gh,
        cohorte or a command a gate rule names."""
        if self.unwire_text(code):
            return
        if PROTECTED_NAME_RE.search(code):
            self.ask("the code references a file the Cohorte gate depends on (gate config, settings "
                     "or preflight stamp) — confirm it only reads it")
        elif self.ctx.mentions_core(code):
            self.ask("the code references the machine-wide cohorte install, which agents never "
                     "write — confirm it only reads it")
        if not SPAWN_RE[lang].search(code):
            return
        if self.raw_deny(code):
            return
        joined = re.sub(r"(['\"])\s*\+\s*\1", "", code)
        for m in STRING_LIT_RE.finditer(joined):
            lit = m.group(1) if m.group(1) is not None else m.group(2)
            if not lit or " " not in lit or "\n" in lit:
                continue
            try:
                parse_command(lit)
            except ParseError:
                continue                        # prose (`can't …`), not a command
            self.analyze_text(lit, state.copy(), depth + 1)
        names = {"git", "gh", "glab", "cohorte"}
        for pats in (self.ctx.deny_pats, self.ctx.ask_pats, self.ctx.branch_pats):
            for p in pats:
                names.update(s.name for s in p.segs if s.name)
        hit = sorted(n for n in names if re.search(r"(?<![\w.-])%s(?![\w.-])" % re.escape(n), code))
        if hit:
            self.ask("the code starts processes and names `%s`, whose arguments the gate can't "
                     "follow — confirm" % "`, `".join(hit[:3]))
