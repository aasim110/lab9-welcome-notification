import { createHmac } from 'node:crypto';

const MIN_SECRET_LENGTH = 32;

/**
 * Only plain decimal identifiers are accepted; objects, arrays and operators never pass.
 * @param {unknown} id
 * @returns {string | null}
 */
export function parseCustomerId(id) {
  if ((typeof id !== 'string' && typeof id !== 'number') ||
      !/^[1-9][0-9]*$/.test(String(id)) || !Number.isSafeInteger(Number(id))) return null;
  return String(id);
}

/**
 * Commerce sends UTC as "YYYY-MM-DD HH:MM:SS". Normalised so equal instants sort and hash equally.
 * @param {unknown} value
 * @returns {string | null}
 */
export function parseEventTime(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)(Z|[+-]\d{2}:\d{2})?$/.exec(value.trim());
  if (!match) return null;
  const date = new Date(`${match[1]}T${match[2]}${match[3] ?? 'Z'}`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Customer IDs are small integers, so a plain hash could be reversed by counting. Keyed HMACs cannot.
 * @param {unknown} secret
 */
export function createKeyDeriver(secret) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error('CUSTOMER_KEY_SECRET is missing or too short');
  }
  const hmac = (/** @type {string} */ text) => createHmac('sha256', secret).update(text).digest('hex');
  return {
    customerKey: (/** @type {string} */ id) => hmac(`customer:v1:${id}`),
    // Idempotency key = customer + creation time: stable across redelivery and duplicate save events.
    attemptId: (/** @type {string} */ id, /** @type {string} */ eventAt) => hmac(`welcome:v1:${id}:${eventAt}`),
  };
}
