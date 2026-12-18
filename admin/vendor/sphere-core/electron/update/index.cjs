'use strict';
// Gemeinsamer Update-Kern der Electron-Apps von Sphere Interactive (CommonJS).
//   CommonJS:   const upd = require('<…>/vendor/sphere-core/electron/update/index.cjs')
//   ES-Module:  import { createUpdateCore } from '<…>/vendor/sphere-core/electron/update/index.cjs'
//   TypeScript: import { createUpdateCore } from '<…>/vendor/sphere-core/electron/update'  (Typen: index.d.ts)
// Kopie in einer App nie von Hand ändern.

const CORE_VERSION = '1.2.0';

const {
  compareVersions,
  isValidVersion,
  sha256File,
  waitForFile,
  waitForExit,
  isRunning,
  launchDetached,
  hideFile,
  removeZoneIdentifier,
} = require('./util.cjs');
const { STATUS_FILE, INSTALL_WINDOW_MS, readStatus, writeStatus, evaluateStatus, installRunning, exeLocked } = require('./status.cjs');
const { extractZip, listZip } = require('./zip.cjs');
const { hashTree, copyTree } = require('./tree.cjs');
const { defaultHelperFlag, helperJobFromArgv, validateJob, validateRelaunchArgs, isNsisLaunchDir, isSafeCleanupDir } = require('./job.cjs');
const { runPortableSwap, runFolderSwap } = require('./swap.cjs');
const { runUpdateHelperProcess, runHelperModeIfRequested } = require('./helper.cjs');
const { normalizeMode, detectMode, createUpdateCore, TEST_FLAG, TEST_ENV, updateTestRequest, prepareUpdateTest } = require('./core.cjs');

module.exports = {
  CORE_VERSION,
  STATUS_FILE,
  INSTALL_WINDOW_MS,
  TEST_FLAG,
  TEST_ENV,
  createUpdateCore,
  detectMode,
  normalizeMode,
  runHelperModeIfRequested,
  runUpdateHelperProcess,
  runPortableSwap,
  runFolderSwap,
  defaultHelperFlag,
  helperJobFromArgv,
  validateJob,
  validateRelaunchArgs,
  readStatus,
  writeStatus,
  evaluateStatus,
  installRunning,
  exeLocked,
  isNsisLaunchDir,
  isSafeCleanupDir,
  updateTestRequest,
  prepareUpdateTest,
  extractZip,
  listZip,
  hashTree,
  copyTree,
  sha256File,
  waitForFile,
  waitForExit,
  isRunning,
  launchDetached,
  hideFile,
  removeZoneIdentifier,
  compareVersions,
  isValidVersion,
};
