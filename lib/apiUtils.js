'use strict';
/**
 * Shared helpers for commands that talk to external APIs.
 *
 * - Sane default timeout so a dead backend fails fast instead of hanging a
 *   command until the HTTP client's own (much longer) timeout.
 * - API keys come from the environment only. Nothing in this repo may carry
 *   a hardcoded key; when a key is missing the user gets a clear message
 *   naming the env var to set.
 * - Commands whose only backend is permanently down reply immediately with
 *   a clear "unavailable" message instead of timing out.
 */

const HTTP_TIMEOUT = 10000;
const HTTP_TIMEOUT_LONG = 30000;

/** Return the env var value, or null when unset/blank. */
function envKey(name) {
  const value = process.env[name];
  return value && String(value).trim() ? String(value).trim() : null;
}

/**
 * Reply that a command is unavailable because its backend is down.
 * Returns the sendMessage promise so handlers can `return unavailable(...)`.
 */
function unavailable(sock, chatId, message, command, detail) {
  const text =
    `⚠️ *${command} is currently unavailable.*\n\n` +
    (detail ||
      'The external service this command relied on is offline, and no working replacement is available yet.') +
    '\nPlease try again later.';
  return sock.sendMessage(chatId, { text }, { quoted: message });
}

/** Reply that a required API key env var is not configured. */
function missingKey(sock, chatId, message, command, envName) {
  const text =
    `⚠️ *${command} is not configured.*\n\n` +
    `The bot owner needs to set the \`${envName}\` environment variable ` +
    '(see .env.example) for this command to work.';
  return sock.sendMessage(chatId, { text }, { quoted: message });
}

module.exports = { HTTP_TIMEOUT, HTTP_TIMEOUT_LONG, envKey, unavailable, missingKey };
