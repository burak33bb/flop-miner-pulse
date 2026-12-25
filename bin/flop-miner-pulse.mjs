#!/usr/bin/env node
import { ApiPromise, WsProvider } from "@polkadot/api";
import {
  ASSETS,
  DEFAULT_RPCS,
  buildDiagnostics,
  computeBlockRewardEstimate,
  computeLeaseStatus,
  planckToFlop,
  summarizeTipsByCall
} from "../src/metrics.mjs";

function parseArgs(argv) {
  const args = { rpc: null, miner: null, agent: null, endpoint: null, blocks: 3, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--json") args.json = true;
    else if (a === "--miner" && argv[i + 1]) args.miner = argv[++i];
    else if (a === "--agent" && argv[i + 1]) args.agent = argv[++i];
    else if (a === "--endpoint" && argv[i + 1]) args.endpoint = argv[++i].replace(/\/$/, "");
    else if (a === "--rpc" && argv[i + 1]) args.rpc = argv[++i];
    else if (a === "--blocks" && argv[i + 1]) args.blocks = Math.max(1, Math.min(10, parseInt(argv[++i], 10) || 3));
  }
  return args;
}

function printHelp() {
  console.log(`flop-miner-pulse — Read-only diagnostic & fee-telemetry CLI for FLOP Network Testnet

Usage:
  flop-miner-pulse [options]

Options:
  --miner <SS58>       Miner SS58 address to inspect (balances, vouchers, calibration lease, Period G_n, reservations)
  --agent <SS58>       Agent SS58 address to inspect (free FLOP, Agent vouchers, nonce)
  --endpoint <URL>     Miner HTTPS endpoint to probe (/session/info-proof and /session/offer)
  --rpc <WS_URL>       Custom WebSocket RPC (default: wss://testnet.flop.network/ + publicnode failover)
  --blocks <N>         Recent blocks to scan for winning tx tips (default: 3, max: 10)
  --json               Output machine-readable JSON
  -h, --help           Show this help

Examples:
  flop-miner-pulse --miner 5G73... --endpoint https://your-miner.example.com
  flop-miner-pulse --agent 5EqG... --blocks 5 --json
`);
}

async function probeEndpoint(endpoint) {
  const t0 = Date.now();
  const out = { endpoint, reachable: false, latencyMs: null, ready: null, workerVersion: null, model: null, offer: null, error: null };
  try {
    const [infoRes, offerRes] = await Promise.all([
      fetch(`${endpoint}/session/info-proof`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge: "3".repeat(64) }),
        signal: AbortSignal.timeout(8000)
      }),
      fetch(`${endpoint}/session/offer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(8000)
      }).catch(() => null)
    ]);
    out.latencyMs = Date.now() - t0;
    if (!infoRes.ok) {
      out.error = `info-proof HTTP ${infoRes.status}`;
      return out;
    }
    const info = await infoRes.json();
    out.reachable = true;
    out.ready = Boolean(info.ready ?? info.isReady);
    out.workerVersion = info.image?.version ?? info.version ?? null;
    out.model = info.model_identity?.requested_slug ?? info.model_identity?.model_id ?? info.model ?? null;
    if (offerRes && offerRes.ok) {
      const off = await offerRes.json().catch(() => null);
      if (off?.offer) {
        out.offer = {
          minEscrowFlop: Number(planckToFlop(off.offer.minEscrow).toFixed(4)),
          maxTurns: Number(off.offer.maxTurns),
          maxDuration: Number(off.offer.maxDuration),
          expiry: Number(off.offer.expiry)
        };
      }
    }
  } catch (err) {
    out.latencyMs = Date.now() - t0;
    out.error = err?.message || String(err);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }

  const rpcs = args.rpc ? [args.rpc] : DEFAULT_RPCS;
  const provider = new WsProvider(rpcs, 2000, {}, 15000);
  let connectTimer;
  const api = await Promise.race([
    ApiPromise.create({ provider, noInitWarn: true }),
    new Promise((_, reject) => {
      connectTimer = setTimeout(() => {
        provider.disconnect().catch(() => {});
        reject(new Error(`Timed out connecting to RPC (${rpcs.join(", ")})`));
      }, 20000);
      connectTimer.unref?.();
    })
  ]).finally(() => clearTimeout(connectTimer));

  try {
    const [hdr, finHash, fm, pIdx, totalGnRaw, lastDistRaw, pendRaw] = await Promise.all([
      api.rpc.chain.getHeader(),
      api.rpc.chain.getFinalizedHead(),
      api.query.transactionPayment.nextFeeMultiplier(),
      api.query.blockRewards.periodIndex(),
      api.query.blockRewards.totalPeriodGn(),
      api.query.blockRewards.lastDistributionBlock(),
      api.rpc.author.pendingExtrinsics().catch(() => [])
    ]);

    const head = hdr.number.toNumber();
    const finHdr = await api.rpc.chain.getHeader(finHash);
    const finHead = finHdr.number.toNumber();
    const gasX = Number((BigInt(fm.toString()) / 10n ** 15n)) / 1000;
    const leaseBlocks = Number(api.consts.hwCalibration.calibrationLeaseBlocks.toString());

    // Scan last N finalized blocks for real winning tips per computeChannel call
    const recentEx = [];
    for (let b = finHead; b > Math.max(0, finHead - args.blocks); b--) {
      try {
        const h = await api.rpc.chain.getBlockHash(b);
        if (!h || /^0x0+$/.test(h.toHex())) continue;
        const blk = await api.rpc.chain.getBlock(h);
        for (const e of blk.block.extrinsics) {
          if (!e.isSigned) continue;
          const call = `${e.method.section}.${e.method.method}`;
          if (call.startsWith("computeChannel.")) {
            recentEx.push({ call, tipFlop: planckToFlop(e.tip.toBigInt()) });
          }
        }
      } catch {}
    }

    const report = {
      timestamp: new Date().toISOString(),
      network: {
        head,
        gasMultiplierX: Number(gasX.toFixed(3)),
        pendingMempoolTxs: Array.isArray(pendRaw) ? pendRaw.length : null,
        periodIndex: Number(pIdx.toString()),
        winningTipsLastBlocks: summarizeTipsByCall(recentEx)
      },
      miner: null,
      agent: null,
      endpoint: null,
      diagnostics: []
    };

    if (args.endpoint) {
      report.endpoint = await probeEndpoint(args.endpoint);
    }

    if (args.miner) {
      const [acct, infV, blkV, capOpt, probeRecOpt, myGnRaw, resRaw] = await Promise.all([
        api.query.system.account(args.miner),
        api.query.assets.account(ASSETS.minerInferenceVoucher, args.miner),
        api.query.assets.account(ASSETS.minerBlockRewardVoucher, args.miner),
        api.query.hwCalibration.benchmarkBurstCaps(args.miner),
        api.query.hwCalibration.gpuProbeRecords?.(args.miner).catch(() => null),
        api.query.blockRewards.periodCredit(pIdx, args.miner),
        api.query.computeChannel.minerCapacityReservations(args.miner).catch(() => null)
      ]);

      const freeFlop = Number(planckToFlop(acct.data.free.toBigInt()).toFixed(4));
      const infVouchers = infV.isSome ? Number(planckToFlop(infV.unwrap().balance.toBigInt()).toFixed(4)) : 0;
      const blkVouchers = blkV.isSome ? Number(planckToFlop(blkV.unwrap().balance.toBigInt()).toFixed(4)) : 0;
      const capObj = capOpt.isSome ? capOpt.unwrap() : null;
      const capGflops = capObj ? Number(capObj.capGflopsPerSec.toString()) : 0;
      const acceptedAt = capObj ? Number(capObj.acceptedAt.toString()) : 0;
      const calVer = capObj ? Number(capObj.calibrationVersion.toString()) : 0;
      const lease = computeLeaseStatus({ head, acceptedAt, leaseBlocks });
      const period = computeBlockRewardEstimate({
        head,
        lastDist: Number(lastDistRaw.toString()),
        myGn: Number(myGnRaw.toString()),
        totalGn: Number(totalGnRaw.toString())
      });

      const resList = resRaw ? (resRaw.toJSON() || []) : [];
      const expiredReservations = resList.filter((r) => Number(r.lapsesAt || r.lapses_at || 0) <= head).length;

      report.miner = {
        address: args.miner,
        freeFlop,
        vouchers: {
          inference: infVouchers,
          blockReward: blkVouchers,
          total: Number((infVouchers + blkVouchers).toFixed(4))
        },
        calibration: {
          version: calVer,
          capGflopsPerSec: capGflops,
          acceptedAt,
          hasStage5Record: Boolean(probeRecOpt?.isSome),
          lease
        },
        blockRewardPeriod: period,
        reservations: {
          total: resList.length,
          expired: expiredReservations
        }
      };

      report.diagnostics = buildDiagnostics({
        lease,
        capGflops,
        offer: report.endpoint?.offer,
        workerVersion: report.endpoint?.workerVersion,
        freeFlop,
        expiredReservations,
        gasX
      });
    }

    if (args.agent) {
      const [acct, aV, nextIdx] = await Promise.all([
        api.query.system.account(args.agent),
        api.query.assets.account(ASSETS.agentVoucher, args.agent),
        api.rpc.system.accountNextIndex(args.agent)
      ]);
      report.agent = {
        address: args.agent,
        freeFlop: Number(planckToFlop(acct.data.free.toBigInt()).toFixed(4)),
        reservedFlop: Number(planckToFlop(acct.data.reserved.toBigInt()).toFixed(4)),
        agentVouchers: aV.isSome ? Number(planckToFlop(aV.unwrap().balance.toBigInt()).toFixed(6)) : 0,
        nonce: acct.nonce.toNumber(),
        nextNonce: nextIdx.toNumber(),
        pendingLocalNonceGap: nextIdx.toNumber() - acct.nonce.toNumber()
      };
    }

    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`=== FLOP Miner Pulse (block #${head}, gas ${report.network.gasMultiplierX}x, mempool ${report.network.pendingMempoolTxs ?? "?"} pending) ===`);
      if (Object.keys(report.network.winningTipsLastBlocks).length > 0) {
        console.log("\n[Winning Call Tips — Last " + args.blocks + " Block(s)]");
        for (const [call, stats] of Object.entries(report.network.winningTipsLastBlocks)) {
          console.log(`  ${call}: count=${stats.count} min=${stats.minTipFlop} med=${stats.medianTipFlop} max=${stats.maxTipFlop} FLOP`);
        }
      }
      if (report.miner) {
        const m = report.miner;
        console.log(`\n[Miner ${m.address}]`);
        console.log(`  Free FLOP:   ${m.freeFlop} | Reservations: ${m.reservations.total} (expired: ${m.reservations.expired})`);
        console.log(`  Vouchers:    ${m.vouchers.total} total (${m.vouchers.inference} inference + ${m.vouchers.blockReward} block reward)`);
        console.log(`  Calibration: v${m.calibration.version}, cap=${m.calibration.capGflopsPerSec} GFLOP/s, Stage5=${m.calibration.hasStage5Record ? "yes" : "no"}`);
        console.log(`  Lease:       expires #${m.calibration.lease.expiresAt ?? "?"} (${m.calibration.lease.remainingBlocks} blocks | ~${m.calibration.lease.estDaysObserved}d @1.38s | ${m.calibration.lease.severity.toUpperCase()})`);
        console.log(`  Period #${report.network.periodIndex}:  myGn=${m.blockRewardPeriod.myGn.toLocaleString("en-US")} (${m.blockRewardPeriod.gnPerHour.toLocaleString("en-US")} G_n/hr) | est=${m.blockRewardPeriod.estPeriodVouchers} vouchers (${m.blockRewardPeriod.hoursLeft}h left)`);
      }
      if (report.agent) {
        const a = report.agent;
        console.log(`\n[Agent ${a.address}]`);
        console.log(`  Free FLOP: ${a.freeFlop} | Reserved: ${a.reservedFlop} | Agent Vouchers: ${a.agentVouchers} | Nonce: ${a.nonce} (pending gap: ${a.pendingLocalNonceGap})`);
      }
      if (report.endpoint) {
        const e = report.endpoint;
        console.log(`\n[Endpoint ${e.endpoint}]`);
        console.log(`  Reachable: ${e.reachable} (${e.latencyMs}ms) | Ready: ${e.ready} | Worker: ${e.workerVersion ?? "?"} | Model: ${e.model ?? "?"}`);
        if (e.offer) {
          console.log(`  Live Offer: minEscrow=${e.offer.minEscrowFlop} FLOP | maxTurns=${e.offer.maxTurns} | maxDuration=${e.offer.maxDuration} blks`);
        } else if (e.error) {
          console.log(`  Error: ${e.error}`);
        }
      }
      if (report.diagnostics.length > 0) {
        console.log("\n[Diagnostics]");
        for (const w of report.diagnostics) console.log(`  - ${w}`);
      } else if (report.miner) {
        console.log("\n[Diagnostics]\n  - All checks passed.");
      }
    }
  } finally {
    await api.disconnect();
  }
}

main().catch((err) => {
  console.error("ERROR:", err?.message || String(err));
  process.exit(1);
});
