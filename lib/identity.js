'use strict';
/**
 * Small LID-aware identity helpers (Wave 2B).
 *
 * WhatsApp now addresses many users by LID (`<id>@lid`) instead of phone JID
 * (`<number>@s.whatsapp.net`). The two numeric parts are NOT interchangeable:
 * a LID number is not a phone number. The only reliable bridge between the
 * forms is a record that pairs them: a group participant
 * ({ id, lid, phoneNumber }), the socket's own user ({ id, lid }), or the
 * `participantAlt` / `remoteJidAlt` fields on a message key.
 *
 * This is the local `sameUser`/`canonicalId` implementation for the command
 * layer, following the approach in the Baileys research notes. If/when the
 * library layer grows a persisted PN<->LID alias table, these helpers should
 * delegate to it; call sites should not need to change.
 */

/** Strip the `:device` part and normalise a JID. Bare digits become a phone JID. */
function normalizeJid(jid) {
  if (!jid) return '';
  const raw = String(jid).trim();
  if (!raw) return '';
  if (!raw.includes('@')) {
    const digits = raw.replace(/[^0-9]/g, '');
    return digits ? `${digits}@s.whatsapp.net` : '';
  }
  const [user, domain] = raw.split('@');
  return `${user.split(':')[0]}@${domain}`;
}

/** Numeric user part of a JID (phone number for PN JIDs, LID id for LID JIDs). */
function jidUser(jid) {
  return normalizeJid(jid).split('@')[0] || '';
}

function isLidJid(jid) {
  return normalizeJid(jid).endsWith('@lid');
}

/** All JID forms a group participant record links together. */
function participantAliases(participant) {
  if (!participant) return [];
  const forms = [participant.id, participant.lid, participant.phoneNumber]
    .map(normalizeJid)
    .filter(Boolean);
  return Array.from(new Set(forms));
}

/**
 * Canonical storage key for a user: the phone JID when a pairing record is
 * available, otherwise the JID exactly as received (normalised). Never
 * fabricates a phone JID out of a LID number or vice versa.
 */
function canonicalId(jid, participants) {
  const normalized = normalizeJid(jid);
  if (!normalized) return '';
  const participant = findParticipant(normalized, participants);
  if (participant) {
    const phone = participantAliases(participant).find((a) => a.endsWith('@s.whatsapp.net'));
    if (phone) return phone;
    if (participant.id) return normalizeJid(participant.id);
  }
  return normalized;
}

/** Find the participant record that mentions this JID (or bare phone digits). */
function findParticipant(jidOrDigits, participants) {
  if (!jidOrDigits || !Array.isArray(participants)) return null;
  const raw = String(jidOrDigits).trim();
  const normalized = normalizeJid(raw);
  const digits = raw.replace(/[^0-9]/g, '');
  return (
    participants.find((p) => {
      const aliases = participantAliases(p);
      if (aliases.includes(normalized)) return true;
      // Typed phone number: only match against phone-form aliases, never a LID.
      if (!raw.includes('@') && digits) {
        return aliases.some((a) => a === `${digits}@s.whatsapp.net`);
      }
      return false;
    }) || null
  );
}

/**
 * True when two JIDs denote the same user: identical after normalisation, or
 * linked by a participant pairing record. Numeric parts are never compared
 * across domains (a LID number equalling a phone number proves nothing).
 */
function sameUser(a, b, participants) {
  const na = normalizeJid(a);
  const nb = normalizeJid(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const participant = findParticipant(na, participants);
  return !!participant && participantAliases(participant).includes(nb);
}

/**
 * Resolve user input (mention JID, reply participant, or typed phone number)
 * to the JID WhatsApp currently uses for that person in this group, when the
 * group metadata knows them. Falls back to the input as given (typed digits
 * become a phone JID, which is the only form a typed number can mean).
 */
function resolveParticipantJid(input, participants) {
  if (!input) return '';
  const participant = findParticipant(input, participants);
  if (participant && participant.id) return normalizeJid(participant.id);
  return normalizeJid(input);
}

/** Alternate-address fields Baileys puts on a message key, normalised. */
function senderAltIds(message) {
  const key = (message && message.key) || {};
  return Array.from(
    new Set(
      [key.participantAlt, key.remoteJidAlt].map(normalizeJid).filter(Boolean)
    )
  );
}

/**
 * Owner check that understands LIDs. `ownerNumbers` are configured phone
 * numbers (and possibly LID ids) as digit strings. A sender matches when:
 *  - their JID user part is a configured owner number, or
 *  - they are the socket's own account (id or lid), or
 *  - an alternate-address field matches, or
 *  - a group participant record links their LID to an owner phone number.
 */
function isOwnerJid(senderId, ownerNumbers, opts = {}) {
  const { sock = null, participants = null, altIds = [] } = opts;
  const owners = new Set((ownerNumbers || []).map((n) => String(n).replace(/[^0-9]/g, '')).filter(Boolean));
  if (!senderId || owners.size === 0) return false;

  const candidates = [senderId, ...altIds].map(normalizeJid).filter(Boolean);
  for (const candidate of candidates) {
    if (owners.has(jidUser(candidate))) return true;
    const participant = findParticipant(candidate, participants);
    if (participant && participantAliases(participant).some((a) => owners.has(jidUser(a)))) {
      return true;
    }
  }

  if (sock && sock.user) {
    const ownForms = [sock.user.id, sock.user.lid].map(normalizeJid).filter(Boolean);
    if (candidates.some((c) => ownForms.includes(c))) return true;
    if (participants && ownForms.length) {
      const ownParticipant = participants.find((p) =>
        participantAliases(p).some((a) => ownForms.includes(a))
      );
      if (ownParticipant && candidates.some((c) => participantAliases(ownParticipant).includes(c))) {
        return true;
      }
    }
  }
  return false;
}

module.exports = {
  normalizeJid,
  jidUser,
  isLidJid,
  participantAliases,
  canonicalId,
  findParticipant,
  sameUser,
  resolveParticipantJid,
  senderAltIds,
  isOwnerJid,
};
