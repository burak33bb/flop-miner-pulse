export const DEFAULT_RPCS = [
  "wss://testnet.flop.network/",
  "wss://flop-testnet-rpc.publicnode.com"
];

export const ASSETS = {
  agentVoucher: "0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee",
  minerInferenceVoucher: "0xc0c7530b3840cb2e29ac8714fda06d6c1f353bcc20e2dbb156693c772bb4ad14",
  minerBlockRewardVoucher: "0x78e5757334229e6422f53c9ee8117f2dab4b7f6dd08827d20d35df8fe5cce86e"
};

export const PERIOD_BLOCKS = 86400;
export const PERIOD_REWARD_VOUCHERS = 6_220_800;
export const DEFAULT_OBSERVED_BLOCK_SEC = 1.38;

export function planckToFlop(raw) {
  return Number(BigInt(raw)) / 1e18;
}

export function computeLeaseStatus({ head, acceptedAt, leaseBlocks, observedBlockSec = DEFAULT_OBSERVED_BLOCK_SEC }) {
  if (!acceptedAt || !leaseBlocks) {
    return { active: false, expiresAt: null, remainingBlocks: 0, estDaysObserved: 0, estDaysNominal: 0, severity: "critical" };
  }
  const expiresAt = acceptedAt + leaseBlocks;
  const remainingBlocks = Math.max(0, expiresAt - head);
  const estDaysObserved = Number(((remainingBlocks * observedBlockSec) / 86400).toFixed(2));
  const estDaysNominal = Number((remainingBlocks / 86400).toFixed(2));
  let severity = "ok";
  if (remainingBlocks === 0) severity = "expired";
  else if (estDaysNominal < 2) severity = "critical";
  else if (estDaysNominal < 4) severity = "warn";
  return {
    active: remainingBlocks > 0,
    expiresAt,
    remainingBlocks,
    estDaysObserved,
    estDaysNominal,
    severity
  };
}

export function computeBlockRewardEstimate({ head, lastDist, myGn, totalGn, observedBlockSec = DEFAULT_OBSERVED_BLOCK_SEC }) {
  const blocksPerHour = 3600 / observedBlockSec;
  const elapsedBlocks = Math.max(1, head - lastDist);
  const remainingBlocks = Math.max(0, lastDist + PERIOD_BLOCKS - head);
  const elapsedHrs = Number((elapsedBlocks / blocksPerHour).toFixed(2));
  const hoursLeft = Number((remainingBlocks / blocksPerHour).toFixed(2));
  const periodHrs = PERIOD_BLOCKS / blocksPerHour;
  const estPeriodVouchers = totalGn > 0 ? Number(((myGn / totalGn) * PERIOD_REWARD_VOUCHERS).toFixed(4)) : 0;
  const estHourlyRate = Number((estPeriodVouchers / periodHrs).toFixed(4));
  const gnPerHour = Math.round(myGn / Math.max(0.1, elapsedHrs));
  return {
    elapsedHrs,
    hoursLeft,
    myGn,
    totalGn,
    gnPerHour,
    estPeriodVouchers,
    estHourlyRate
  };
}

export function parseSemverScore(versionStr) {
  const parts = String(versionStr || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  return (parts[0] || 0) * 1_000_000 + (parts[1] || 0) * 1_000 + (parts[2] || 0);
}

export function summarizeTipsByCall(extrinsics) {
  const buckets = new Map();
  for (const ex of extrinsics) {
    const key = ex.call;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(ex.tipFlop);
  }
  const out = {};
  for (const [call, vals] of buckets.entries()) {
    vals.sort((a, b) => a - b);
    const min = vals[0] ?? 0;
    const median = vals[Math.floor(vals.length / 2)] ?? 0;
    const max = vals[vals.length - 1] ?? 0;
    out[call] = {
      count: vals.length,
      minTipFlop: Number(min.toFixed(4)),
      medianTipFlop: Number(median.toFixed(4)),
      maxTipFlop: Number(max.toFixed(4))
    };
  }
  return out;
}

export function buildDiagnostics({ lease, capGflops, offer, workerVersion, freeFlop, expiredReservations, gasX }) {
  const warnings = [];
  if (lease && !lease.active) {
    warnings.push("CRITICAL: Calibration lease has expired; renew via Stage 5 gpu-probe before serving.");
  } else if (lease && lease.severity !== "ok") {
    warnings.push(`WARN: Calibration lease expires at #${lease.expiresAt} (~${lease.estDaysObserved}d at 1.38s/blk, ~${lease.estDaysNominal}d nominal). Prepare Stage 5 renewal.`);
  }
  if (capGflops > 0 && capGflops <= 213) {
    warnings.push(`INFO: Low retained calibration cap (${capGflops} GFLOP/s). Stage 5 GPU probe measurement unlocks hardware throughput and higher concurrency.`);
  }
  if (workerVersion && parseSemverScore(workerVersion) < 1860) {
    warnings.push(`WARN: Worker version ${workerVersion} predates v0.1.860+ multi-turn close sealing (#3813). Upgrade to v0.1.865+.`);
  }
  if (offer && capGflops > 0 && capGflops <= 500 && offer.maxDuration && offer.maxDuration < 2400) {
    warnings.push(`TIP: maxDuration=${offer.maxDuration} blocks caps per-channel G_n at ${(capGflops * offer.maxDuration).toLocaleString()}. Raising SESSION_OFFER_MAX_DURATION_SECONDS to 3600 triples single-channel G_n ceiling.`);
  }
  if (expiredReservations > 0) {
    warnings.push(`WARN: ${expiredReservations} expired capacity reservation(s) still held on-chain; run computeChannel.timeout() to free slots.`);
  }
  if (typeof freeFlop === "number" && gasX > 10 && freeFlop < gasX * 1.5) {
    warnings.push(`CRITICAL: Free balance (${freeFlop.toFixed(2)} FLOP) is close to single-tx fee at ${gasX}x gas.`);
  }
  return warnings;
}
