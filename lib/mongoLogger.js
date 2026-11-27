'use strict';

const os = require('os');
const crypto = require('crypto');
const { Writable } = require('stream');

const rawStderrWrite = process.stderr.write.bind(process.stderr);

function normalizeMongoUrl(raw) {
    if (!raw) return '';
    return String(raw)
        .trim()
        .replace(/^["']|["']$/g, '')
        .trim()
        .replace(/([?&]w=majority)=+(?=&|$)/gi, '$1');
}

const MONGO_URL = normalizeMongoUrl(process.env.MONGO_URL || process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGODB_URL || '');
const ENABLED = Boolean(MONGO_URL) && String(process.env.MONGO_LOGS || 'true').toLowerCase() !== 'false';
const LOG_TTL_SECONDS = Math.max(3600, parseInt(process.env.MONGO_LOG_TTL_SECONDS || String(3 * 24 * 60 * 60), 10) || 259200);
const FLUSH_INTERVAL_MS = Math.max(1000, parseInt(process.env.MONGO_LOG_FLUSH_MS || '3000', 10) || 3000);
const MAX_QUEUE_SIZE = 500;
const BATCH_SIZE = 50;
const FLUSH_THRESHOLD = 25;
const RING_SIZE = 250;

const BOOT_ID = crypto.randomBytes(4).toString('hex');
const SERVICE_NAME = process.env.KOYEB_APP_NAME || process.env.KOYEB_SERVICE_NAME || process.env.BOT_NAME || process.env.BOTNAME || 'PGWIZ-MD';
const INSTANCE_ID = process.env.KOYEB_ALLOCATION_ID || process.env.HOSTNAME || os.hostname();
const PID = process.pid;

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

let seqCounter = 0;
let BotLogModel = null;
let mongooseRef = null;
let isConnecting = false;
let isFlushing = false;
let activeFlushPromise = null;
let flushTimer = null;
let initTried = false;

const queue = [];
const recentRing = [];

function stripAnsi(str) {
    return String(str || '').replace(ANSI_REGEX, '');
}

function sanitizeText(str) {
    let clean = stripAnsi(str);
    // Redact credential strings if any accidentally appear in log text
    clean = clean.replace(/(mongodb(?:\+srv)?:\/\/[^:\s/]+:)[^@\s/]+(@)/gi, '$1***$2');
    if (clean.length > 4000) {
        clean = clean.slice(0, 4000) + '...(truncated)';
    }
    return clean;
}

function formatArgs(args) {
    const parts = [];
    for (const arg of args) {
        if (arg === undefined) continue;
        if (arg === null) {
            parts.push('null');
            continue;
        }
        if (typeof arg === 'string') {
            parts.push(arg);
        } else if (arg instanceof Error) {
            const code = arg?.output?.statusCode || arg?.code;
            const prefix = code ? `[${code}] ` : '';
            const stackSnippet = arg.stack ? `\n${String(arg.stack).slice(0, 1200)}` : '';
            parts.push(`${prefix}${arg.name || 'Error'}: ${arg.message}${stackSnippet}`);
        } else if (Buffer.isBuffer(arg)) {
            parts.push(`<Buffer len=${arg.length}>`);
        } else if (typeof arg === 'object') {
            try {
                const serialized = JSON.stringify(arg, (k, v) => {
                    if (Buffer.isBuffer(v) || (v && v.type === 'Buffer')) return '<Buffer>';
                    if (/privKey|noiseKey|signedIdentityKey|signedPreKey|advSecretKey|secret|password/i.test(k)) return '[REDACTED]';
                    return v;
                });
                parts.push(serialized && serialized.length > 1200 ? serialized.slice(0, 1200) + '...' : (serialized || '[Object]'));
            } catch {
                parts.push(String(arg));
            }
        } else {
            parts.push(String(arg));
        }
    }
    return sanitizeText(parts.join(' '));
}

function getBotJid() {
    try {
        const id = global.botInstance?.user?.id;
        return id ? String(id).split(':')[0] : null;
    } catch {
        return null;
    }
}

function ensureModel() {
    if (!ENABLED) return null;
    if (BotLogModel) return BotLogModel;

    try {
        const mongoose = require('mongoose');
        mongooseRef = mongoose;

        if (mongoose.models.BotLog) {
            BotLogModel = mongoose.models.BotLog;
        } else {
            const botLogSchema = new mongoose.Schema({
                ts: { type: Date, default: Date.now, expires: LOG_TTL_SECONDS },
                seq: { type: Number, index: true },
                bootId: { type: String, index: true },
                service: { type: String, index: true },
                instanceId: { type: String },
                pid: { type: Number },
                botJid: { type: String },
                level: { type: String, index: true },
                source: { type: String },
                message: { type: String },
                meta: { type: mongoose.Schema.Types.Mixed }
            }, {
                collection: 'bot_logs',
                versionKey: false
            });

            botLogSchema.index({ bootId: 1, seq: 1 });
            botLogSchema.index({ ts: -1 });
            BotLogModel = mongoose.model('BotLog', botLogSchema);
        }

        if (mongoose.connection.readyState === 0 && !isConnecting) {
            isConnecting = true;
            mongoose.connect(MONGO_URL, {
                serverSelectionTimeoutMS: 10000
            }).then(() => {
                isConnecting = false;
                flush().catch(() => {});
            }).catch((err) => {
                isConnecting = false;
                try {
                    rawStderrWrite(`[MONGO-LOGGER] Connection error: ${err.message}\n`);
                } catch {}
            });
        }

        if (!initTried) {
            initTried = true;
            mongoose.connection.on('connected', () => {
                isConnecting = false;
                flush().catch(() => {});
            });
        }

        return BotLogModel;
    } catch (err) {
        if (!initTried) {
            initTried = true;
            try {
                rawStderrWrite(`[MONGO-LOGGER] Init failed: ${err.message}\n`);
            } catch {}
        }
        return null;
    }
}

function startFlushLoop() {
    if (flushTimer || !ENABLED) return;
    flushTimer = setInterval(() => {
        flush().catch(() => {});
    }, FLUSH_INTERVAL_MS);
    if (typeof flushTimer.unref === 'function') {
        flushTimer.unref();
    }
}

async function flush(limit = BATCH_SIZE) {
    if (!ENABLED) return 0;
    if (activeFlushPromise) {
        await activeFlushPromise;
    }
    if (isFlushing || queue.length === 0) return 0;

    const Model = ensureModel();
    if (!Model || !mongooseRef || mongooseRef.connection.readyState !== 1) {
        return 0;
    }

    isFlushing = true;
    activeFlushPromise = (async () => {
        let written = 0;
        try {
            while (queue.length > 0 && mongooseRef.connection.readyState === 1) {
                const batch = queue.splice(0, limit);
                try {
                    await Model.insertMany(batch, { ordered: false });
                    written += batch.length;
                } catch (err) {
                    try {
                        rawStderrWrite(`[MONGO-LOGGER] Flush error (${batch.length} docs dropped): ${err.message}\n`);
                    } catch {}
                    break;
                }
            }
        } finally {
            isFlushing = false;
            activeFlushPromise = null;
        }
        return written;
    })();

    return await activeFlushPromise;
}

function pushEntry(level, source, message, meta = null) {
    const cleanMsg = sanitizeText(message);
    if (!cleanMsg && !meta) return;

    const entry = {
        ts: new Date(),
        seq: ++seqCounter,
        bootId: BOOT_ID,
        service: SERVICE_NAME,
        instanceId: INSTANCE_ID,
        pid: PID,
        botJid: getBotJid(),
        level: String(level || 'info').toLowerCase(),
        source: String(source || 'app'),
        message: cleanMsg,
        ...(meta ? { meta } : {})
    };

    recentRing.push(entry);
    if (recentRing.length > RING_SIZE) {
        recentRing.shift();
    }

    if (!ENABLED) return;

    if (queue.length >= MAX_QUEUE_SIZE) {
        queue.shift();
    }
    queue.push(entry);

    ensureModel();
    startFlushLoop();

    if (queue.length >= FLUSH_THRESHOLD && mongooseRef?.connection?.readyState === 1) {
        flush().catch(() => {});
    }
}

function log(level, source, messageOrArgs, meta = null) {
    try {
        const msg = Array.isArray(messageOrArgs)
            ? formatArgs(messageOrArgs)
            : sanitizeText(messageOrArgs);
        pushEntry(level, source, msg, meta);
    } catch {}
}

function telemetry(event, meta = {}) {
    try {
        pushEntry('telemetry', 'lifecycle', String(event || 'event'), meta);
    } catch {}
}

function mapPinoLevel(num) {
    if (num >= 60) return 'fatal';
    if (num >= 50) return 'error';
    if (num >= 40) return 'warn';
    if (num >= 30) return 'info';
    if (num >= 20) return 'debug';
    return 'trace';
}

function createBaileysPinoStream() {
    let leftover = '';
    return new Writable({
        write(chunk, encoding, callback) {
            try {
                leftover += chunk.toString('utf8');
                const lines = leftover.split(/\r?\n/);
                leftover = lines.pop() || '';
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    try {
                        const obj = JSON.parse(trimmed);
                        const level = mapPinoLevel(Number(obj.level || 30));
                        const msg = obj.msg || obj.message || 'baileys';
                        const meta = {};
                        for (const [k, v] of Object.entries(obj)) {
                            if (k === 'level' || k === 'time' || k === 'pid' || k === 'hostname' || k === 'msg' || k === 'message') continue;
                            if (/key|secret|password|creds/i.test(k)) continue;
                            if (k === 'trace' && typeof v === 'string') {
                                meta.trace = v.slice(0, 1200);
                            } else if (k === 'err' && v && typeof v === 'object') {
                                meta.err = { message: v.message, name: v.type || v.name, code: v.output?.statusCode || v.code };
                            } else {
                                meta[k] = v;
                            }
                        }
                        pushEntry(level === 'error' || level === 'fatal' ? 'error' : 'baileys', 'baileys', `[baileys:${level}] ${msg}`, Object.keys(meta).length ? meta : null);
                    } catch {
                        pushEntry('baileys', 'baileys', trimmed);
                    }
                }
            } catch {}
            if (typeof callback === 'function') callback();
        }
    });
}

function getRecent(limit = 100) {
    const n = Math.max(1, Math.min(Number(limit) || 100, RING_SIZE));
    return recentRing.slice(-n);
}

async function queryRecent({ limit = 100, level = null, bootId = null } = {}) {
    const n = Math.max(1, Math.min(Number(limit) || 100, 500));
    const Model = ensureModel();
    if (ENABLED && Model && mongooseRef?.connection?.readyState === 1) {
        const filter = {};
        if (level) filter.level = String(level).toLowerCase();
        if (bootId) filter.bootId = String(bootId);
        return await Model.find(filter).sort({ ts: -1, seq: -1 }).limit(n).lean();
    }
    return getRecent(n).reverse();
}

function isEnabled() {
    return ENABLED;
}

function getBootId() {
    return BOOT_ID;
}

module.exports = {
    isEnabled,
    getBootId,
    log,
    telemetry,
    flush,
    getRecent,
    queryRecent,
    createBaileysPinoStream,
    formatArgs,
    sanitizeText
};
