import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  covers,
  isOfferBacked,
  isTimeoutLongEnough,
  MIN_TRADE_TIMEOUT_MINUTES,
  toUnits,
  whyOfferCannotBeBought,
  whyOfferIsHidden,
} from "../src/utils/tradeBacking.ts";

// LTC offers from Core's /crosschain/tradeoffers on 2026-12-14. Each fake AT
// holds 0.00999959 QORT while it advertises thousands.
const FAKE_LTC_OFFERS = [
  ["ALLay21TwPUkdRuJgpXyBcPqoiWYK26rAN", "6930.00000000"],
  ["AQLaTu7gev5EQBE1TmxCYnWGLSbesXfZ9y", "19825.00000000"],
  ["AQrLiVLPfZy9AHNgvsdUVFBDWi6zSW8YKD", "9500.00000000"],
  ["ASfGRkAQzZUQppokxW6PUvPoer6zk1w9LH", "13342.00000000"],
  ["AZVfKYrVdp3SUFCYxxXicQ2E1L1SJDpw7e", "500.00000000"],
  ["AahNg5XfRyoG1MnZGG2CeF2WzS8gXsJQJk", "8300.00000000"],
].map(([qortalAtAddress, qortAmount]) => ({
  qortalAtAddress,
  qortAmount,
  qortBalance: "0.00999959",
  tradeTimeout: 120,
}));

// An offer made the usual way: the AT holds the amount plus 0.001 QORT, less
// its first execution.
const BACKED_LTC_OFFER = {
  qortalAtAddress: "ALbXYvoDJ9ZgC22dmLA2R4cEV7we7C6745",
  qortAmount: "20.00000000",
  qortBalance: "20.00099959",
  expectedForeignAmount: "1.86283180",
  tradeTimeout: 60,
  mode: "OFFERING",
  foreignBlockchain: "LITECOIN",
};

// An old offer whose AT has spent some of the amount on execution fees.
const FEE_SHORT_LTC_OFFER = {
  qortalAtAddress: "AcneeYEa5BBXHry3vCk1jS3HiuXxxZeiHu",
  qortAmount: "130.00000000",
  qortBalance: "129.50963453",
};

describe("toUnits", () => {
  it("reads Core's amount strings exactly", () => {
    assert.equal(toUnits("0.00999959"), 999959n);
    assert.equal(toUnits("6930.00000000"), 693000000000n);
    assert.equal(toUnits("12.5"), 1250000000n);
    assert.equal(toUnits("92233720368.54775807"), 9223372036854775807n);
  });

  it("reads numbers", () => {
    assert.equal(toUnits(20), 2000000000n);
    assert.equal(toUnits(0.1), 10000000n);
  });

  it("rejects what isn't an amount", () => {
    for (const value of [undefined, null, "", "abc", "-1", "1.123456789", "1e5", NaN, Infinity, -2, {}]) {
      assert.equal(toUnits(value), null, String(value));
    }
  });
});

describe("covers", () => {
  it("needs the amount plus the fees of each round", () => {
    // A round is at most 500 steps at 0.00000001 QORT each.
    assert.equal(covers(100001000n, 100000000n, 2n), true);
    assert.equal(covers(100000999n, 100000000n, 2n), false);
    assert.equal(covers(100000500n, 100000000n, 1n), true);
    assert.equal(covers(100000499n, 100000000n, 1n), false);
    assert.equal(covers(100000000n, 100000000n, 2n), false);
    assert.equal(covers(99999999n, 100000000n, 2n), false);
  });

  it("refuses a zero payment or zero rounds", () => {
    assert.equal(covers(100000n, 0n, 2n), false);
    assert.equal(covers(100000000n, 1n, 0n), false);
  });
});

describe("isOfferBacked", () => {
  it("hides the fake LTC offers", () => {
    for (const offer of FAKE_LTC_OFFERS) {
      assert.equal(isOfferBacked(offer), false, offer.qortalAtAddress);
    }
  });

  it("keeps an offer whose AT holds the amount", () => {
    assert.equal(isOfferBacked(BACKED_LTC_OFFER), true);
  });

  it("hides an offer short only by AT fees", () => {
    assert.equal(isOfferBacked(FEE_SHORT_LTC_OFFER), false);
  });

  it("needs the fees of two AT rounds on top of the amount", () => {
    // 2 rounds of 500 steps at 0.00000001 QORT: 0.00001 QORT.
    assert.equal(isOfferBacked({ qortAmount: "1.00000000", qortBalance: "1.00001000" }), true);
    assert.equal(isOfferBacked({ qortAmount: "1.00000000", qortBalance: "1.00000999" }), false);
    assert.equal(isOfferBacked({ qortAmount: "1.00000000", qortBalance: "1.00000000" }), false);
  });

  it("hides an offer whose balance is unknown", () => {
    // The offers websocket sends no qortBalance.
    assert.equal(isOfferBacked({ qortAmount: "20.00000000" }), false);
    assert.equal(isOfferBacked(null), false);
  });
});

describe("isTimeoutLongEnough", () => {
  it("needs a trade timeout of 60 minutes or more", () => {
    assert.equal(MIN_TRADE_TIMEOUT_MINUTES, 60);
    // Live offers on 2026-12-14 use 60, 120, 1440 or 10080 minutes.
    for (const minutes of [60, 120, 1440, 10080]) {
      assert.equal(isTimeoutLongEnough(minutes), true, String(minutes));
    }
    for (const minutes of [59, 30, 5, 1, 0, -60, NaN]) {
      assert.equal(isTimeoutLongEnough(minutes), false, String(minutes));
    }
  });

  it("refuses a timeout that isn't a number", () => {
    for (const value of [undefined, null, "120", {}]) {
      assert.equal(isTimeoutLongEnough(value), false, String(value));
    }
  });
});

describe("whyOfferIsHidden", () => {
  it("shows a backed offer with a long enough timeout", () => {
    assert.equal(whyOfferIsHidden(BACKED_LTC_OFFER), null);
    assert.equal(whyOfferIsHidden({ ...BACKED_LTC_OFFER, tradeTimeout: 10080 }), null);
  });

  it("hides a backed offer whose timeout is too short", () => {
    assert.equal(whyOfferIsHidden({ ...BACKED_LTC_OFFER, tradeTimeout: 59 }), "shortTimeout");
    assert.equal(whyOfferIsHidden({ ...BACKED_LTC_OFFER, tradeTimeout: 5 }), "shortTimeout");
    // A short timeout is known from the websocket, before the balance is.
    assert.equal(
      whyOfferIsHidden({ ...BACKED_LTC_OFFER, qortBalance: undefined, tradeTimeout: 5 }),
      "shortTimeout"
    );
  });

  it("hides an offer until its balance and timeout are known", () => {
    assert.equal(whyOfferIsHidden({ ...BACKED_LTC_OFFER, qortBalance: undefined }), "unchecked");
    assert.equal(whyOfferIsHidden({ ...BACKED_LTC_OFFER, tradeTimeout: undefined }), "unchecked");
    assert.equal(whyOfferIsHidden(null), "unchecked");
  });

  it("hides the fake LTC offers and offers short only by AT fees", () => {
    for (const offer of FAKE_LTC_OFFERS) {
      assert.equal(whyOfferIsHidden(offer), "unbacked", offer.qortalAtAddress);
    }
    assert.equal(whyOfferIsHidden({ ...FEE_SHORT_LTC_OFFER, tradeTimeout: 120 }), "unbacked");
  });
});

describe("whyOfferCannotBeBought", () => {
  const listed = {
    qortalAtAddress: BACKED_LTC_OFFER.qortalAtAddress,
    qortAmount: "20.00000000",
    foreignAmount: "1.86283180",
    tradeTimeout: 60,
  };
  const at = {
    ATAddress: BACKED_LTC_OFFER.qortalAtAddress,
    assetId: 0,
    isFinished: false,
    hadFatalError: false,
    isFrozen: false,
  };

  it("lets a backed offer through", () => {
    assert.equal(whyOfferCannotBeBought(listed, BACKED_LTC_OFFER, at, "LITECOIN"), null);
  });

  it("refuses an AT that doesn't hold the amount", () => {
    const trade = { ...BACKED_LTC_OFFER, qortBalance: "0.00999959" };
    assert.equal(
      whyOfferCannotBeBought(listed, trade, at, "LITECOIN"),
      "its trade AT holds only 0.00999959 QORT"
    );
    const noBalance = { ...BACKED_LTC_OFFER, qortBalance: undefined };
    assert.equal(
      whyOfferCannotBeBought(listed, noBalance, at, "LITECOIN"),
      "its trade AT's balance is unknown"
    );
  });

  it("refuses when the node can't confirm the offer", () => {
    assert.equal(
      whyOfferCannotBeBought(listed, null, at, "LITECOIN"),
      "it couldn't be checked on the node"
    );
    assert.equal(
      whyOfferCannotBeBought(listed, BACKED_LTC_OFFER, null, "LITECOIN"),
      "it couldn't be checked on the node"
    );
    assert.equal(
      whyOfferCannotBeBought(listed, { ...BACKED_LTC_OFFER, qortalAtAddress: "AOther" }, at, "LITECOIN"),
      "the node returned a different trade"
    );
  });

  it("refuses an offer whose trade timeout is too short", () => {
    assert.equal(
      whyOfferCannotBeBought(
        { ...listed, tradeTimeout: 5 },
        { ...BACKED_LTC_OFFER, tradeTimeout: 5 },
        at,
        "LITECOIN"
      ),
      "its trade timeout is only 5 minutes (a safe trade needs 60 or more)"
    );
    assert.equal(
      whyOfferCannotBeBought(
        { ...listed, tradeTimeout: undefined },
        { ...BACKED_LTC_OFFER, tradeTimeout: undefined },
        at,
        "LITECOIN"
      ),
      "its trade timeout is unknown"
    );
  });

  it("refuses an offer that someone took", () => {
    const trade = { ...BACKED_LTC_OFFER, mode: "TRADING" };
    assert.equal(whyOfferCannotBeBought(listed, trade, at, "LITECOIN"), "it is no longer on offer");
  });

  it("refuses an offer for another coin", () => {
    assert.equal(
      whyOfferCannotBeBought(listed, BACKED_LTC_OFFER, at, "DOGECOIN"),
      "it isn't an offer for this coin"
    );
  });

  it("refuses an AT that has stopped", () => {
    for (const flag of ["isFinished", "hadFatalError", "isFrozen"]) {
      assert.equal(
        whyOfferCannotBeBought(listed, BACKED_LTC_OFFER, { ...at, [flag]: true }, "LITECOIN"),
        "its trade AT has stopped",
        flag
      );
    }
    assert.equal(
      whyOfferCannotBeBought(listed, BACKED_LTC_OFFER, { ...at, assetId: 1 }, "LITECOIN"),
      "its trade AT has stopped"
    );
  });

  it("refuses an offer whose terms differ from the list", () => {
    for (const change of [
      { qortAmount: "21.00000000" },
      { expectedForeignAmount: "1.86283181" },
      { expectedForeignAmount: "0.00000000" },
      { tradeTimeout: 120 },
    ]) {
      assert.equal(
        whyOfferCannotBeBought(listed, { ...BACKED_LTC_OFFER, ...change }, at, "LITECOIN"),
        "its terms changed",
        JSON.stringify(change)
      );
    }
  });
});
