import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDiagnostics,
  computeBlockRewardEstimate,
  computeLeaseStatus,
  parseSemverScore,
  planckToFlop,
  summarizeTipsByCall
} from "../src/metrics.mjs";

test("planckToFlop converts 18-decimal raw units accurately", () => {
  assert.equal(planckToFlop("1000000000000000000"), 1);
  assert.equal(planckToFlop(200_000_000_000_000_000n), 0.2);
});

test("computeLeaseStatus calculates remaining blocks and severity thresholds", () => {
  const ok = computeLeaseStatus({ head: 1_800_000, acceptedAt: 1_700_000, leaseBlocks: 604_800 });
  assert.equal(ok.active, true);
  assert.equal(ok.expiresAt, 2_304_800);
  assert.equal(ok.remainingBlocks, 504_800);
  assert.equal(ok.severity, "ok");

  const crit = computeLeaseStatus({ head: 2_250_000, acceptedAt: 1_700_000, leaseBlocks: 604_800 });
  assert.equal(crit.severity, "critical");

  const exp = computeLeaseStatus({ head: 2_305_000, acceptedAt: 1_700_000, leaseBlocks: 604_800 });
  assert.equal(exp.active, false);
  assert.equal(exp.severity, "expired");
});

test("computeBlockRewardEstimate computes proportional vouchers and G_n/hr", () => {
  const est = computeBlockRewardEstimate({
    head: 1_944_000,
    lastDist: 1_900_800,
    myGn: 1_000_000,
    totalGn: 1_000_000_000_000
  });
  assert.equal(est.estPeriodVouchers, 6.2208);
  assert.ok(est.gnPerHour > 50_000);
  assert.ok(est.hoursLeft > 15 && est.hoursLeft < 18);
});

test("summarizeTipsByCall groups and orders tips per extrinsic", () => {
  const summary = summarizeTipsByCall([
    { call: "computeChannel.settle", tipFlop: 0.18 },
    { call: "computeChannel.settle", tipFlop: 0.16 },
    { call: "computeChannel.settle", tipFlop: 0.22 },
    { call: "computeChannel.registerSessionEvidence", tipFlop: 0.08 }
  ]);
  assert.equal(summary["computeChannel.settle"].count, 3);
  assert.equal(summary["computeChannel.settle"].minTipFlop, 0.16);
  assert.equal(summary["computeChannel.settle"].medianTipFlop, 0.18);
  assert.equal(summary["computeChannel.settle"].maxTipFlop, 0.22);
  assert.equal(summary["computeChannel.registerSessionEvidence"].count, 1);
});

test("parseSemverScore compares miner-worker versions cleanly", () => {
  assert.ok(parseSemverScore("0.1.865") >= 1860);
  assert.ok(parseSemverScore("0.1.844") < 1860);
  assert.ok(parseSemverScore("v0.2.0") > parseSemverScore("0.1.865"));
});

test("buildDiagnostics flags outdated workers, low maxDuration, and expired reservations", () => {
  const warnings = buildDiagnostics({
    lease: { active: true, expiresAt: 2_316_401, estDaysObserved: 2.1, estDaysNominal: 1.5, severity: "critical" },
    capGflops: 185,
    offer: { maxDuration: 1200 },
    workerVersion: "0.1.745",
    freeFlop: 100,
    expiredReservations: 2,
    gasX: 100
  });
  assert.equal(warnings.length, 6);
  assert.ok(warnings.some((w) => w.includes("0.1.745")));
  assert.ok(warnings.some((w) => w.includes("maxDuration=1200")));
  assert.ok(warnings.some((w) => w.includes("2 expired")));
});
