// All commission maths is done in integer cents to avoid floating point drift.
const toCents = (amount) => Math.round(Number(amount) * 100);
const fromCents = (cents) => Math.round(cents) / 100;

module.exports = { toCents, fromCents };
