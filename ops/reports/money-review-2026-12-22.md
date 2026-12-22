# GoalBrew: is it making money? (22 Dec 2026)

Data-based analysis only — I am not a licensed adviser. Every figure below comes from the live engine
database (`/var/lib/goalbrew/engine.db`): real settled bets, not simulations.

## The short answer

No, and the football side is the clearer of the two. Three months, ~2,750 real bets, about **-£275 of
betting losses on top of ~£195 of running costs**. The one statistically solid finding in the whole
dataset is not a winning strategy — it is that the horse prices being taken are **11.6% below Betfair's
starting price**, which is fixable.

## Football: no edge, and the sample is big enough to say so

24 Sep – 22 Dec 2026, 2,453 settled bets, £3,994 turnover, average stake £1.63.

| | Value |
|---|---|
| Net profit | **-£174.04** |
| ROI | **-4.36%** |
| 95% confidence range | -8.1% to -0.6% |

The whole plausible range is negative. With 2,453 bets, a genuinely profitable model would have shown up
by now; this rules one out. -4.36% is about what the exchange spread plus 2% commission costs, which is
the signature of picking at random with respect to price and paying the transaction costs.

No month was profitable: Sep -£31.67, Oct -£117.21, Nov +£0.31, Dec -£25.47.

### No strategy is making money

Every strategy with a real sample is negative or flat. The best is *Dominant momentum 0-0*: +13.1% ROI,
but only 71 bets (t = 2.06), it is the best of 18 strategies tested — which is exactly what chance
produces — and it has no December data at all. I would not treat it as an edge.

| Strategy | n | Staked | P/L | ROI |
|---|---|---|---|---|
| Dominant momentum 0-0 | 71 | £74 | +£9.77 | +13.1% |
| GS Match Odds Fave | 111 | £111 | +£2.12 | +1.9% |
| OG 2 SHG | 518 | £723 | -£15.20 | -2.1% |
| Time to fight | 317 | £437 | -£13.62 | -3.1% |
| Favourite pressure level | 108 | £170 | -£17.86 | -10.5% |
| Blistering Momentum | 93 | £131 | -£23.13 | -17.6% |

### The one real pattern: late entries

2,196 of the 2,453 bets back "over". The later you back an over, the more the clock works against you,
and the data shows exactly that:

| Entry minute | n | Staked | P/L | ROI |
|---|---|---|---|---|
| Before 60' | 1,330 | £1,841 | -£11.86 | **-0.64%** (flat) |
| 60' or later | 857 | £1,674 | -£113.14 | **-6.76%** (t = -2.11) |

Before the hour the betting roughly breaks even. After it, it bleeds. That has a sensible mechanism
rather than being a data-mined slice.

## Horses: the singles are fine, the Yankee is the leak

Oct – 22 Dec 2026, £5,281 staked.

| Bet type | Staked | P/L | ROI |
|---|---|---|---|
| Singles (win + each-way) | £3,922 | **+£160.07** | **+4.08%** |
| EW Yankees | £1,359 | **-£260.40** | **-19.16%** |
| All in | £5,281 | -£100.33 | -1.90% |

The Yankee is 26% of turnover and lost more than the whole net loss. Without it the horse betting is
slightly ahead.

### Why the Yankee loses while the singles don't

Price. Across 254 bets with a Betfair starting price to compare against, the price taken averaged
**0.884 of Betfair SP** — only **31.5% beat SP** (z ≈ -5.9, i.e. essentially certain, not luck).

An 11.6% handicap per leg compounds in a multiple:

| Bet | Price handicap |
|---|---|
| Single | 11.6% |
| Double | ~22% |
| Treble | ~31% |
| Fourfold | ~39% |

That alone explains a -19% Yankee sitting next to +4% singles. A multiple cannot survive it.

### What the prices are costing

The same win bets, same stakes, settled at Betfair SP instead of the price taken:

| | ROI |
|---|---|
| At the price actually taken | -7.71% |
| At Betfair SP | **-2.66%** |

About **£121 of the loss was price, not selection**. On rank 1 (the NAP) alone it is the difference
between -2.05% and **+4.4%**.

### The tipster itself

266 settled tips, level 1pt win bets at Betfair SP: **-13.5% ROI**.

| Rank | n | ROI at SP |
|---|---|---|
| 1 (NAP) | 68 | -4.2% |
| 2 | 67 | **-34.4%** |
| 3 | 67 | +3.4% |
| 4 | 64 | -19.4% |

Rank 2 is consistently the worst, on both measures. Rank 1 is near break-even, rank 3 marginally
positive — both on samples too small to prove anything.

## The arithmetic problem

| Item | Per month |
|---|---|
| Server (after the move) | ~£20.40 |
| "Other spend" (not itemised anywhere in the repo) | £45.00 |
| **Total** | **~£65** |

Football turnover is about £1,331/month. Covering £65/month of costs from it needs **+4.9% ROI**. The
best in-play bettors make 1–3%. At an average stake of £1.63 the stakes can never carry the cost base —
this is arithmetic, not a question of better strategies.

The Betfair bank is down to **£38.78**.

## What the data supports

1. **Stop the football betting.** 2,453 bets is enough to be decisive. The engine is good software and
   the data collection is genuinely solid — keep it as a free research tool if you enjoy it, but with no
   money on it.
2. **Itemise and cancel the £45/month.** It is the single biggest line and nothing in the repo justifies
   it. That is a bigger, more certain saving than any strategy change.
3. **Drop the EW Yankee.** -£260 on 26% of turnover, with a mechanical explanation for why it cannot
   work at these prices.
4. **Drop rank 2.** The worst selection on every measure.
5. **Take Betfair SP rather than the tipped price.** This is the only statistically certain finding in
   the data and it is worth about 11.6% a bet.

That leaves NAP + rank 3 singles, taken at SP, tracked on the free artifact, with near-zero running
costs. It is the only configuration in three months of data that is not losing money.

## Honest caveats

- +4.08% on the singles is **not** statistically proven (about 0.4 standard errors). It is consistent
  with break-even. It is the only positive with real turnover behind it, and the Yankee and the price
  gap explain the rest, which is why I lead with it — not because it is established.
- Rank-level and strategy-level samples are small. Reading too much into any one of them is how the
  football side ended up with 18 strategies and no edge.
- Past results do not guarantee future ones.
