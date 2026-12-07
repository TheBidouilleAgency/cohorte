"""`ShipGate`: a feature branch leaves the machine only once ship-check has passed on its code.

`git push` of a branch — and `gh pr create` for it — whose name ends in the id of a spec of the
project (`specs/<id>.md`, status past `draft` and before `merged`/`abandoned`) needs a
`.claude/ship.ok` stamp written by `<core>/pipeline/scripts/ship-check.sh <id>` for that id and
branch, whose content digest equals the tree of the commit being pushed (`.claude` and `specs`
left out, the digest preflight.sh computes). Otherwise the call gets "ask" — a person may still
push work in progress for safekeeping; unattended, nobody can, and the push is denied.
Off with `"ship_check": false` in gate-config.json. A branch with no spec is not concerned.
"""

import os
import re
import shutil
import tempfile

from .runtime import git_env, run_git
from .shell import is_flag_word
from .config import git_top_and_common
from .git import BRANCH_SUBST_RE

# ── the ship gate ────────────────────────────────────────────────────────────
SHIP_FREE_STATUSES = {"draft", "merged", "abandoned"}
GH_CREATE_WITH_ARG = {"-B", "--base", "-H", "--head", "-t", "--title", "-b", "--body", "-F",
                      "--body-file", "-R", "--repo", "-a", "--assignee", "-l", "--label", "-m",
                      "--milestone", "-p", "--project", "-r", "--reviewer", "-T", "--template"}


def commit_tree_digest(rev, cwd):
    """The tree of commit `rev` with `.claude` and `specs` left out — what ship-check.sh (and
    preflight.sh) digest from the working tree, so a commit of exactly that content matches."""
    tmp = tempfile.mkdtemp(prefix="cohorte-ship-")
    try:
        env = git_env({"GIT_INDEX_FILE": os.path.join(tmp, "index")})
        r = run_git(["read-tree", rev], cwd, env=env)
        if not r or r[0] != 0:
            return None
        run_git(["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ".claude", "specs"],
                cwd, env=env)
        w = run_git(["write-tree"], cwd, env=env)
        return w[1].strip() if w and w[0] == 0 and w[1].strip() else None
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def spec_status(path):
    """The `status:` of a spec's front-matter ("" when it has none), None when unreadable."""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            lines = fh.read(16384).replace("\r", "").split("\n")
    except OSError:
        return None
    if not lines or lines[0] != "---":
        return ""
    for ln in lines[1:]:
        if ln == "---":
            break
        m = re.match(r"^status:\s*['\"]?([A-Za-z-]+)", ln)
        if m:
            return m.group(1)
    return ""


class ShipGate(object):
    def ship_gate(self, inv, state, seg_unknown):
        if self.ctx.cfg.get("ship_check") is False:
            return
        if inv.name == "gh":
            vals = [w.value for w in inv.args if not is_flag_word(w)]
            if vals[:2] != ["pr", "create"] or not state.cwd_known or seg_unknown:
                return
            head = None
            a = inv.args
            for k, w in enumerate(a):
                if not w.dynamic and w.value in ("-H", "--head") and k + 1 < len(a):
                    head = a[k + 1]
                elif not w.dynamic and w.value.startswith("--head="):
                    head = w.value.split("=", 1)[1]
            if head is not None and not isinstance(head, str):
                if head.dynamic:
                    return
                head = head.value
            if head is not None:
                head = head.split(":", 1)[-1]
            else:
                head = self.branch_at(state)
            if head:
                self.ship_branch(head, state, "`gh pr create`")
            return
        if inv.git is None or inv.git.sub != "push" or inv.push is None:
            return
        if seg_unknown or not state.cwd_known or inv.git.relocated:
            return
        pi = inv.push
        if pi.flags & {"-n", "--dry-run", "--delete", "-d", "--tags"} or pi.delete_like:
            return
        refs = pi.positionals if pi.repo is not None else pi.positionals[1:]
        srcs = []
        skip = False
        for r in refs:
            if skip:
                skip = False
                continue
            if r.dynamic:
                if BRANCH_SUBST_RE.match(r.raw):
                    srcs.append(self.branch_at(state))
                continue
            v = r.value.lstrip("+")
            if v == "tag":
                skip = True
                continue
            src = v.split(":", 1)[0]
            if not src:
                continue
            if src in ("HEAD", "@"):
                srcs.append(self.branch_at(state))
            elif src.startswith("refs/heads/"):
                srcs.append(src[len("refs/heads/"):])
            elif not src.startswith("refs/"):
                srcs.append(src)
        if not refs and not pi.all and not pi.mirror:
            srcs.append(self.branch_at(state))
        for b in dict.fromkeys(s for s in srcs if s):
            self.ship_branch(b, state, "`git push`")

    def ship_branch(self, branch, state, via):
        sid = branch.rsplit("/", 1)[-1]
        if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", sid) or self.ctx.is_default(branch):
            return
        top = git_top_and_common(state.cwd)[0]
        roots = [r for r in [top] + list(self.ctx.roots) if r]
        spec = None
        for r in dict.fromkeys(roots):
            p = os.path.join(r, "specs", sid + ".md")
            if os.path.isfile(p):
                spec = p
                break
        if spec is None:
            return
        status = spec_status(spec)
        if status in SHIP_FREE_STATUSES:
            return
        cur = self.branch_at(state)
        rev = "refs/heads/" + branch
        rr = run_git(["rev-parse", "--verify", "-q", rev], state.cwd)
        if rr is None or rr[0] != 0:
            if branch != cur:
                return                          # no such local branch: git will refuse it
            rev = "HEAD"
        why = None
        stamps = []
        for r in dict.fromkeys(roots):
            p = os.path.join(r, ".claude", "ship.ok")
            try:
                with open(p, "r", encoding="utf-8", errors="replace") as fh:
                    stamps.append(fh.read(4096).split())
            except OSError:
                continue
        mine = [f for f in stamps if len(f) >= 4 and f[1] == sid and f[2] == branch]
        if not mine:
            why = "no ship-check stamp for it (.claude/ship.ok)"
        else:
            digest = commit_tree_digest(rev, state.cwd)
            if digest is None:
                why = "the gate could not compute the content digest of `%s`" % branch
            elif not any(f[3] == digest for f in mine):
                why = ("the code to push is not the code ship-check passed (changed since, or not "
                       "everything is committed)")
        if why:
            self.ask("%s of `%s` (spec `%s`, status `%s`): ship-check has not passed — %s. Run "
                     "<core>/pipeline/scripts/ship-check.sh %s first (/cohorte-ship does), or "
                     "confirm a work-in-progress push" % (via, branch, sid, status or "none", why, sid))
