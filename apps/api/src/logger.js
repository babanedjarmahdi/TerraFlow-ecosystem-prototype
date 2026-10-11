// TerraFlow Gallery — tiny leveled logger.
// Keeps the historic `[TAG] message` console format so existing local greps and
// the autostart log capture (watchdog redirects child stdout/stderr to
// data/*.log) keep working. No external dependencies.

function log(tag, ...args) {
  console.log('[' + tag + ']', ...args);
}

function warn(tag, ...args) {
  console.warn('[' + tag + ']', ...args);
}

function error(tag, ...args) {
  console.error('[' + tag + ']', ...args);
}

module.exports = { log, warn, error };