'use strict';

// Parsing a predicate creates a candidate, not permission to act. Check the
// entire utterance, including material outside the candidate's own clause.
const quoted = /[“”‘’「」『』"']|转述|复述|举例|转发|原话|(?:他|她|同事|朋友|室友|别人)(?:刚才)?(?:说|发的|讲的)/u;
const withdrawn = /玩笑|逗(?:你|大家|人)|闹着玩|骗(?:你|大家|人)|反(?:话|语)|讽刺|才怪|说(?:错|反)了|当我没说|不作数|别当真|收回|算我没说|并非如此|胡说的/u;
const hypothetical = /假如|假设|如果|倘若|要是|万一|除非|假装/u;

function affirmed(text, candidate, {report, conditional} = {}) {
  // Only a standalone denial of joking qualifies; never remove a following
  // retraction, a quotation, or a report from the evidence check.
  const retracts = text.split(/[，,。！!；;：:]/u).some(part =>
    !/^(?:我)?(?:并)?不(?:是|是在)?开玩笑(?:的)?$/u.test(part.trim()) && withdrawn.test(part));
  if (!candidate || quoted.test(text) || retracts || report?.test(text)) return false;
  // A reminder may explicitly specify a future trigger; its own parser must
  // bind that condition to the owner's commute, not to a present assertion.
  if (candidate.kind === 'todo.request') return true;
  if (hypothetical.test(text) || conditional?.test(text)) return false;
  return true;
}

module.exports = {affirmed};
