'use strict';
// The versioned JSON contract of the CLI. Every `--json` output carries `"schema": "cohorte.<name>/<major>"` as its
// first key; the JSON Schema of each is shipped in schemas/<name>.json and described in docs/reference/json.md.
//
// The rule for a consumer (another tool, a script): match on the name and the major. Within a major, fields are only
// ever added — never removed, renamed or retyped — so ignore what you do not know. A breaking change bumps the major
// and is announced in the CHANGELOG; the previous major is then gone (cohorte emits one version of each output).

const MAJOR = {
  specs: 1,
  doctor: 1,
  metrics: 1,
  'ticket-list': 1,
  'ticket-show': 1,
  ticket: 1,
  'flow-step': 1,
  'autopilot-status': 1,
  'autopilot-control': 1,
  'watch-event': 1,
  detached: 1,
  'take-over': 1,
  acceptance: 1,
  'new-project': 1,
  'ship-check': 1,
  error: 1,
};

function id(name) {
  if (!(name in MAJOR)) throw new Error(`unknown output schema: ${name}`);
  return `cohorte.${name}/${MAJOR[name]}`;
}

/** `obj` with its schema tag first. */
function tag(name, obj) { return { schema: id(name), ...obj }; }

module.exports = { MAJOR, id, tag };
