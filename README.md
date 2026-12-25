# flop-miner-pulse

Lightweight, **100% read-only** diagnostic & call-aware fee-telemetry CLI for **FLOP Network Testnet** GPU miners and AI agents.

Built from real operator debugging on FLOP Testnet (`runtime 1014057–1014058`), `flop-miner-pulse` gives operators a single command to inspect the on-chain and endpoint metrics that determine settlement reliability, slot hygiene, calibration lease survival, and `MinerBlockReward` pacing — **never touches private keys, mnemonics, or `.env` secrets**.

## What It Checks

1. **Call-Aware Winning Tip Telemetry (`100x` Congestion Ready):**
   - Scans recent finalized blocks and reports live `min / median / max` winning tips per `computeChannel.*` extrinsic (`registerSessionEvidence`, `submitToplocEvidence`, `openChannelWithProfiledOffer`, `settle`, `timeout`, `dropCapacityReservation`, `forceAck`, `forceOpen`) alongside live mempool depth (`author.pendingExtrinsics`).
   - Built specifically because different extrinsic weights require different winning tips during congestion (see [flop-labs/network#4401](https://github.com/flop-labs/network/issues/4401)).
2. **Calibration Lease Countdown & Stage 5 Status (`hwCalibration`):**
   - Exact expiry block (`acceptedAt + calibrationLeaseBlocks`), remaining blocks, estimated days at observed block speed (`~1.38s/block`) vs nominal (`1s/block`), retained cap, and `gpuProbeRecords` presence.
3. **Live `MinerBlockReward` Period Pacing (`blockRewards`):**
   - Current `periodIndex`, accumulated `myGn`, live `G_n/hr` burn rate, estimated proportional period vouchers (`6,220,800` pool), and time left before payout.
4. **On-Chain Vouchers, Balances & Nonce Gaps:**
   - `MinerInferenceFee`, `MinerBlockReward`, and `Agent` voucher asset balances plus free/reserved FLOP and local pending nonce gaps.
5. **Miner Endpoint & Offer Health (`/session/info-proof` + `/session/offer`):**
   - Verifies live reachability, latency, `ready` flag, `miner-worker` version (flagging `< v0.1.860` lacking `#3813` close sealing), `minEscrow`, `maxTurns`, and `maxDuration` (`cap * maxDuration` ceiling check).
6. **Capacity Reservation Audit (`computeChannel.minerCapacityReservations`):**
   - Flags expired on-chain reservations holding miner slots hostage.

## Quick Start

```bash
git clone https://github.com/burak33bb/flop-miner-pulse.git
cd flop-miner-pulse
npm install

# Inspect a miner + its public HTTPS endpoint
node ./bin/flop-miner-pulse.mjs \
  --miner <YOUR_MINER_SS58> \
  --endpoint https://your-miner.example.com

# Inspect an agent wallet + last 5 blocks of winning tips as JSON
node ./bin/flop-miner-pulse.mjs \
  --agent <YOUR_AGENT_SS58> \
  --blocks 5 --json
```

## Sample Output

```text
=== FLOP Miner Pulse (block #1983378, gas 100x, mempool 5273 pending) ===

[Winning Call Tips — Last 3 Block(s)]
  computeChannel.registerSessionEvidence: count=325 min=0.0547 med=0.065 max=0.5 FLOP
  computeChannel.submitToplocEvidence: count=32 min=0.0112 med=0.08 max=0.35 FLOP
  computeChannel.openChannelWithProfiledOffer: count=58 min=0.0575 med=0.15 max=0.4752 FLOP
  computeChannel.settle: count=31 min=0.1122 med=0.15 max=0.35 FLOP
  computeChannel.timeout: count=4 min=0.28 med=0.28 max=0.28 FLOP

[Miner 5G73...cPAE]
  Free FLOP:   5538.873 | Reservations: 16 (expired: 1)
  Vouchers:    16340.7661 total (16330.5785 inference + 10.1876 block reward)
  Calibration: v5, cap=185 GFLOP/s, Stage5=no
  Lease:       expires #2316401 (333023 blocks | ~5.32d @1.38s | WARN)
  Period #17:  myGn=356,562 (11,266 G_n/hr) | est=0.189 vouchers (1.47h left)

[Diagnostics]
  - WARN: Calibration lease expires at #2316401 (~5.32d at 1.38s/blk, ~3.85d nominal). Prepare Stage 5 renewal.
  - WARN: 1 expired capacity reservation(s) still held on-chain; run computeChannel.timeout() to free slots.
```

## Run Tests

```bash
npm test
```

## Security

- **Zero keys required:** Uses only public SS58 addresses and public read-only Substrate RPC / HTTP endpoints.
- **No transactions signed or broadcast:** Safe to run in cron jobs, monitoring dashboards, or CI.

## License

MIT
