'use strict';
const os = require('node:os');
const path = require('node:path');

// Resolve on demand: the environment is not a lifetime authorization.
function dataHome() { return process.env.DSH_HOME || path.join(os.homedir(), '.dsh'); }

module.exports = {dataHome};
