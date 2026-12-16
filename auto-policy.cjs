'use strict';
// Explicit CommonJS exports keep Node ESM named imports and host instrumentation compatible.
const admission = require('./modules/admission.cjs');
const capture = require('./modules/capture.cjs');
const recall = require('./modules/recall.cjs');

exports.stopPlacement = admission.stopPlacement;
exports.singlePlacement = admission.singlePlacement;
exports.shadowCapture = capture.shadowCapture;
exports.ongoingArchiveRefusal = admission.ongoingArchiveRefusal;
exports.selfOnlyActivity = recall.selfOnlyActivity;
exports.curatedChoice = admission.curatedChoice;
exports.previousWithdrawal = admission.previousWithdrawal;
exports.historyDirective = admission.historyDirective;
exports.selectCapture = admission.selectCapture;
exports.episodeDecision = capture.episodeDecision;
exports.episodeDecisionFor = capture.episodeDecisionFor;
exports.captureTurn = capture.captureTurn;
exports.selectRecall = recall.selectRecall;
exports.recallAutomatic = recall.recallAutomatic;
exports.recallRoutes = recall.recallRoutes;
exports.baselineOrder = recall.baselineOrder;
exports.scoreRecall = recall.scoreRecall;
exports.finishRecall = recall.finishRecall;
