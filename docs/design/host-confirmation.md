# Proposal — a confirmation channel for a host interface

> Status: **proposal, for decision** (Enzo, with Antoine for François). Nothing here is implemented. The brief of
> 7 December 2026 (lot 6) asks for this page and explicitly not for the code: it touches the rule "the agent does
> not click in the person's stead".

## The question

A host interface — François (the developer's desktop app), later Plica — shows the company flow: it reads
`cohorte watch --json` and the `--json` reads (4.3.0), and it can drive the steps an agent or a pipe may take
(`take`, CP1 approve and CP2 continue relayed with `--note`, `autopilot --pause|--cancel|--resume`).

It cannot make **a person's decisions**: CP0 (validate a ticket), CP3 approve (ship), merge, CP4 (accept), abandon,
a ticket straight to the backlog, take-over. Today those need a `yes` typed on a terminal (stdin a TTY) or a click
in `cohorte ui`. A host would like a button.

## What must hold

1. **An agent cannot make a person's decision**, even an agent of a run the host itself launched, even one with
   Bash. This is the line in [what an agent can and cannot forge](../reference/gate.md#the-company-flow-what-an-agent-can-and-cannot-forge): "it cannot pass for a
   person".
2. **No file, no environment variable is an authority.** An agent with an interpreter can write any file and set
   any variable the user can.
3. Cohorte stays usable without any host (rule of the four products: no free tool needs another).
4. Whatever is added is no weaker than today's TTY rule, which is itself not a strong boundary: a program that
   opens a pseudo-terminal passes it (written in the audit of 7 December).

## Options

### A. The host embeds a terminal (no change in cohorte)

The host opens a pty, runs `cohorte checkpoint <id> approve`, and shows the prompt "type yes to confirm" in its own
terminal pane; the person types `yes`. François already has a terminal.

- For: zero code in cohorte, same guarantee as today, same audit trail (`human/<project>.jsonl`, "terminal").
- Against: not a button. And the same weakness as today: any process that can open a pty — an agent with
  `python3` — can type `yes`. The gate and the default permissions are what stop it, not the TTY.

### B. A host key, registered once by the person, gated by the OS

1. Once, at a real terminal: `cohorte host trust francois <public key>` (typed `yes`) — records the host's Ed25519
   public key in `<data>/hosts.json`, a file the gate already refuses to let agents write (it is under
   `cohorte-ui/`).
2. The host keeps the private key in the OS keychain, **with user presence required** (Touch ID or the session
   password on macOS: `kSecAccessControlUserPresence`), so reading it needs the person, not just the user account.
3. On a click, the host signs `{ project, feature, action, the record's digest, nonce, expiry ≤ 60 s }` and calls
   `cohorte checkpoint <id> approve --confirmed-by francois --signature <sig>` (or a `confirm` verb that reads the
   signed payload on stdin).
4. Cohorte verifies the signature against the registered key, checks the digest still matches the record (no
   decision on a record that moved since the person saw it), refuses a reused nonce, and logs
   `{ by: "host:francois" }` in the human log.

- For: a real button; an agent can neither read the key (user presence) nor reuse a signature (nonce, digest,
  expiry); revocable (`cohorte host forget francois`); per-host audit trail.
- Against: ≈ 200 lines in cohorte (Node has Ed25519 built in) and keychain work in each host; macOS-first (Windows
  Hello / libsecret differ); a host bug that signs without the person's gesture defeats it — the host is trusted
  for that, as `cohorte ui` is today.

### C. Cohorte asks the OS directly

Cohorte shows a native confirmation (Touch ID / password prompt through `LocalAuthentication`, or an `osascript`
dialog) and waits: the person confirms outside any app, the host only starts the verb.

- For: no key management, no trust in the host's code; an agent cannot click a system dialog (short of computer
  use, which the person grants explicitly).
- Against: needs a native helper per OS (a small Swift binary on macOS, nothing yet elsewhere); an `osascript`
  dialog alone is weak (scriptable); a modal in the middle of the host's UI.

### Not proposed

- A token in an environment variable, a confirmation file, a "trusted caller" flag, `--yes`: any agent can produce
  them. The 4.2.0 `COHORTE_CONFIRM_TOKEN` was removed for exactly that.
- Letting the decider answer CP0/CP3/merge/CP4: they are the person's by design.

## Recommendation

- **Now: A.** Document for host authors (François) how to embed the confirmation in a pty pane, and give them the
  exact command (`next` in every `--json` result already carries it). No change in cohorte.
- **If a button is wanted: B**, macOS first, with the user-presence keychain item as a hard requirement — without
  it, B is no better than A. Spec it with Antoine before any code; the key format and the signed payload become
  part of the versioned contract (`schemas/`).
- C only if B's key handling proves too heavy for hosts.

## Decisions needed

1. Is a button in François worth B's cost, or is A (a pty pane) enough for 2027?
2. If B: Ed25519 keys in the macOS keychain with user presence — acceptable for François? Who owns the host side?
3. Should Plica (hosted) ever confirm a person's decision on a machine? (This proposal assumes **no**: a person's
   decision is made on the machine that runs the flow.)
