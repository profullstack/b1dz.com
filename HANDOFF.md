## Done

- The active request is to fix Astra showing “Kraken live execution is unavailable. You can save your limits now.” and add editable, conservative Kraken live defaults. The user previously approved offering opt-in automatic orders with explicit limits. They have not approved actual orders in their own account.
- Production is b1dz.com, deployed commit 5e71ca7993a1149e2d677bfbaba42d28661ebe19 (PR 118). Work from this isolated worktree at /home/anthony/src/profullstack/b1dz-wt-astra-live on fix/astra-kraken-defaults. The original checkout has unrelated branches.
- The existing gate is in packages/core/src/astra-live.ts. Both apps/web/src/app/api/astra-trading/broker/route.ts and apps/daemon/src/astra-broker-worker.ts use it. In production only ASTRA_KRAKEN_PILOT_USER_ID is configured. It exactly matches the verified b1dz CoinPay owner, whose Astra trial is active, and who has no broker settings. Thus the quoted warning is a separate hard-coded rollout gate unrelated to connectivity. Kraken's official bot support page confirms customers can use third-party bots on their accounts.
- Read stackdeclaration and modern-css and told user. The previous alert/A/B releases are already deployed and outside this fix.

## Blockers

- Need confirm actual Kraken readiness through the unlocked daemon credential path, without obtaining account secrets or placing a real order. No reason to require commercial Alpaca approval for users bringing their own Kraken keys. Fee collection stays separate.
- Developer usage guard requested this checkpoint before continuing.

## Next steps

1. Replace the temporary UUID gate with a real Kraken connection readiness state. Keep authenticated active Astra access and explicit authorization mandatory, with order limits. Prefer a loopback daemon control request to test the user's own unlocked key/token using read-only Kraken operations. Distinguish missing keys, locked session and connection failures. Do not use server-wide keys or enable any real orders yourself.
2. Add editable $25/order, $100 new-buy exposure, $50/day and 50 bps starter values for Kraken. Preserve saved Kraken limits and separate draft values when switching Alpaca/Kraken. Review the planner with Kraken pair minimum and fee/cap rounding.
3. Run targeted and monorepo tests, ThreatCrush CI, push feature PR, merge and wait for the normal dev2 deploy, verify fresh external signed-in requests and readiness/defaults with a temporary user. Remove this operational checkpoint from the final PR if possible.
