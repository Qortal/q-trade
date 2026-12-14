/**
 * Checks that a cross-chain trade offer can be bought safely: its AT holds the
 * QORT it advertises, and its trade timeout leaves the buyer time to redeem.
 *
 * An offer's `qortAmount` is only what the seller wrote into the trade AT.
 * What the buyer can actually receive is the AT's own balance, `qortBalance`.
 * An AT that holds less still accepts a buyer, and Core 6.1.9's trade bot then
 * sends the buyer's secret to it, which lets the seller take the buyer's coins.
 *
 * The rule is Core's `TradeBacking.covers()` (develop): the balance must hold
 * the amount plus the fees of one full AT execution round to lock the trade
 * and another to redeem it.
 */

import type { NodeRead } from "./nodeFetch";

/** `ciyamAtSettings` in Core's blockchain.json, in units of 0.00000001 QORT. */
export const AT_FEE_PER_STEP = 1n;
export const AT_MAX_STEPS_PER_ROUND = 500n;

/** Execution rounds an offer must still pay for: one to lock, one to redeem. */
export const OFFER_ROUNDS = 2n;

const UNITS_PER_QORT = 100000000n;
const AMOUNT_PATTERN = /^(\d+)(?:\.(\d{1,8}))?$/;

/**
 * An amount as Core's API sends it ("12.50000000", or a number) in units of
 * 0.00000001, or null when it isn't a valid amount.
 */
export const toUnits = (value: unknown): bigint | null => {
  let text: string;
  if (typeof value === "string") {
    text = value.trim();
  } else if (typeof value === "number" && Number.isFinite(value)) {
    text = value.toFixed(8);
  } else {
    return null;
  }
  const match = AMOUNT_PATTERN.exec(text);
  if (!match) return null;
  const fraction = (match[2] ?? "").padEnd(8, "0");
  return BigInt(match[1]) * UNITS_PER_QORT + BigInt(fraction);
};

/** Core's `TradeBacking.covers(balance, payment, rounds)`. */
export const covers = (
  balance: bigint,
  payment: bigint,
  rounds: bigint
): boolean =>
  payment > 0n &&
  balance >= payment &&
  rounds > 0n &&
  (balance - payment) / rounds / AT_MAX_STEPS_PER_ROUND >= AT_FEE_PER_STEP;

export interface OfferAmounts {
  qortAmount?: unknown;
  qortBalance?: unknown;
}

/**
 * True when the offer's AT holds the QORT it advertises, plus the fees.
 * An offer whose balance isn't known is not backed.
 */
export const isOfferBacked = (offer: OfferAmounts | null | undefined) => {
  const amount = toUnits(offer?.qortAmount);
  const balance = toUnits(offer?.qortBalance);
  return amount !== null && balance !== null && covers(balance, amount, OFFER_ROUNDS);
};

/**
 * The shortest trade timeout, in minutes, an offer may have. Core's trade bot
 * won't create an offer with less, but Core 6.1.9 lets a buyer take one. Once
 * the seller locks the trade, the AT refunds the seller after half the
 * timeout. With a timeout of a few minutes that comes before the buyer's
 * redeem message is processed, and the secret in that message then lets the
 * seller take the buyer's coins as well. Core develop won't send the secret
 * with fewer than 4 blocks left (`TradeBacking.hasRedemptionWindow()`).
 */
export const MIN_TRADE_TIMEOUT_MINUTES = 60;

/** True when a trade timeout, in minutes, leaves the buyer time to redeem. */
export const isTimeoutLongEnough = (tradeTimeout: unknown) =>
  typeof tradeTimeout === "number" && tradeTimeout >= MIN_TRADE_TIMEOUT_MINUTES;

export type HiddenReason = "shortTimeout" | "unchecked" | "unbacked";

/**
 * Why the order book hides an offer, or null when it shows it. An offer whose
 * balance or trade timeout isn't known yet stays hidden until it is.
 */
export const whyOfferIsHidden = (
  offer: (OfferAmounts & { tradeTimeout?: unknown }) | null | undefined
): HiddenReason | null => {
  const tradeTimeout = offer?.tradeTimeout;
  if (typeof tradeTimeout === "number" && !isTimeoutLongEnough(tradeTimeout)) {
    return "shortTimeout";
  }
  if (typeof tradeTimeout !== "number" || toUnits(offer?.qortBalance) === null) {
    return "unchecked";
  }
  return isOfferBacked(offer) ? null : "unbacked";
};

/** An offer as the order book lists it. */
export interface ListedOffer {
  qortalAtAddress?: string;
  qortAmount?: unknown;
  foreignAmount?: unknown;
  tradeTimeout?: number;
}

/** GET /crosschain/trade/{atAddress} */
export interface TradeData {
  qortalAtAddress?: string;
  foreignBlockchain?: string;
  mode?: string;
  qortAmount?: unknown;
  qortBalance?: unknown;
  expectedForeignAmount?: unknown;
  tradeTimeout?: number;
}

/** GET /at/{atAddress} */
export interface AtData {
  ATAddress?: string;
  assetId?: number;
  isFinished?: boolean;
  hadFatalError?: boolean;
  isFrozen?: boolean;
}

/**
 * Why an offer the user picked can't be bought, judged on the node's answers
 * to GET /crosschain/trade/{atAddress} and GET /at/{atAddress} just now, or
 * null when it can be. Follows Core's `TradeBacking.currentOffer()`, and
 * refuses a trade timeout under `MIN_TRADE_TIMEOUT_MINUTES`.
 */
export const whyOfferCannotBeBought = (
  listed: ListedOffer,
  tradeRead: NodeRead<TradeData>,
  atRead: NodeRead<AtData>,
  foreignBlockchain: string
): string | null => {
  // A node that answers that the AT doesn't exist isn't a node that's down.
  if (tradeRead.status === "notFound" || atRead.status === "notFound") {
    return "its trade AT wasn't found on the node";
  }
  if (tradeRead.status !== "ok" || atRead.status !== "ok") {
    return "it couldn't be checked on the node";
  }
  const trade = tradeRead.data;
  const at = atRead.data;
  if (!trade || !at) return "it couldn't be checked on the node";
  if (
    !listed?.qortalAtAddress ||
    trade.qortalAtAddress !== listed.qortalAtAddress ||
    at.ATAddress !== listed.qortalAtAddress
  ) {
    return "the node returned a different trade";
  }
  if (trade.foreignBlockchain !== foreignBlockchain) {
    return "it isn't an offer for this coin";
  }
  if (trade.mode !== "OFFERING") return "it is no longer on offer";
  if (at.assetId !== 0 || at.isFinished || at.hadFatalError || at.isFrozen) {
    return "its trade AT has stopped";
  }
  const qortAmount = toUnits(trade.qortAmount);
  const foreignAmount = toUnits(trade.expectedForeignAmount);
  if (
    qortAmount === null ||
    foreignAmount === null ||
    foreignAmount <= 0n ||
    qortAmount !== toUnits(listed.qortAmount) ||
    foreignAmount !== toUnits(listed.foreignAmount) ||
    (listed.tradeTimeout !== undefined &&
      trade.tradeTimeout !== listed.tradeTimeout)
  ) {
    return "its terms changed";
  }
  if (!isTimeoutLongEnough(trade.tradeTimeout)) {
    return typeof trade.tradeTimeout === "number"
      ? `its trade timeout is only ${trade.tradeTimeout} minutes (a safe trade needs ${MIN_TRADE_TIMEOUT_MINUTES} or more)`
      : "its trade timeout is unknown";
  }
  if (!isOfferBacked(trade)) {
    return toUnits(trade.qortBalance) === null
      ? "its trade AT's balance is unknown"
      : `its trade AT holds only ${trade.qortBalance} QORT`;
  }
  return null;
};
