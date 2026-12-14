import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AgGridReact } from "ag-grid-react";
import {
  ColDef,
  RowClassParams,
  RowStyle,
  SizeColumnsToContentStrategy,
} from "ag-grid-community";
import "ag-grid-community/styles/ag-grid.css";
import "ag-grid-community/styles/ag-theme-alpine.css";
import InfoOutlineIcon from '@mui/icons-material/InfoOutlined';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Snackbar,
  SnackbarCloseReason,
  Tooltip,
  Typography,
} from "@mui/material";
import gameContext from "../../contexts/gameContext";
import { subscribeToEvent, unsubscribeFromEvent } from "../../utils/events";
import { useModal } from "../common/useModal";
import FileSaver from "file-saver";
import { Spacer } from "../common/Spacer";
import { Hourglass } from "react-loader-spinner";
import ErrorIcon from "@mui/icons-material/Error";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { CountdownCircleTimer } from "react-countdown-circle-timer";
import {
  BuyContainer,
  BuyContainerDivider,
  BuyOrderBtn,
  MainContainer,
} from "./Table-styles";

export const baseLocalHost = window.location.host;
// export const baseLocalHost = "127.0.0.1:12391";


import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import moment from "moment";
import {
  MIN_TRADE_TIMEOUT_MINUTES,
  toUnits,
  whyOfferCannotBeBought,
  whyOfferIsHidden,
} from "../../utils/tradeBacking";

const copyToClipboard = (text: string) => {
  navigator.clipboard.writeText(text);
};

// Qortal returns balances as strings, and the trade offers websocket omits
// fields the REST endpoint provides. Only treat a value as a real number when
// it is present and parses cleanly -- Number(null) === 0 would otherwise look
// like a genuine zero balance.
const toFiniteNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// The websocket feed sends `foreignAmount`; the REST endpoint sends
// `expectedForeignAmount`. Resolve whichever is present.
const getForeignAmount = (offer: any): number | null => {
  return (
    toFiniteNumber(offer?.foreignAmount) ??
    toFiniteNumber(offer?.expectedForeignAmount) ??
    toFiniteNumber(offer?.expectedBitcoin) ??
    toFiniteNumber(offer?.btcAmount)
  );
};

const getQortAmount = (offer: any): number | null => {
  return toFiniteNumber(offer?.qortAmount);
};

// Reads a node API path from the node serving the app, then from the public
// node, like the offers snapshot. Null when neither answers.
const getFromNode = async (path: string, isUsingGateway: boolean) => {
  const bases = isUsingGateway
    ? ["https://appnode.qortal.org"]
    : ["", "https://appnode.qortal.org"];
  for (const base of bases) {
    try {
      const response = await fetch(`${base}${path}`, { cache: "no-store" });
      if (response.ok) return await response.json();
    } catch (error) {
      // Try the next node.
    }
  }
  return null;
};

// An order book row as checked before a buy: a websocket offer, or a REST
// offer with foreignAmount copied from expectedForeignAmount.
interface OfferRow {
  qortalAtAddress?: string;
  qortAmount?: unknown;
  foreignAmount?: unknown;
  expectedForeignAmount?: unknown;
  tradeTimeout?: number;
}

interface RowData {
  amountQORT: number;
  priceUSD: number;
  totalUSD: number;
  seller: string;
}

export const saveFileToDisk = async (data) => {
  const dataString = JSON.stringify(data);
  const blob = new Blob([dataString], { type: "application/json" });
  const fileName = "traderecord_" + Date.now() + "_" + ".json";

  await FileSaver.saveAs(blob, fileName);
};

export const autoSizeStrategy: SizeColumnsToContentStrategy = {
  type: "fitCellContents",
};

export const TradeOffers: React.FC<any> = ({ foreignCoinBalance }: any) => {
  const [offers, setOffers] = useState<any[]>([]);
  const [qortalNames, setQortalNames] = useState({});
  const {
    fetchOngoingTransactions,
    onGoingTrades,
    updateTransactionInDB,
    isUsingGateway,
    getCoinLabel,
    selectedCoin,
  } = useContext(gameContext);
  const listOfOngoingTradesAts = useMemo(() => {
    return (
      onGoingTrades
        ?.filter((item) => item?.status !== "trade-failed")
        ?.map((trade) => trade?.qortalAtAddress) || []
    );
  }, [onGoingTrades]);
  const {
    isShow: isShowInfo,
    onCancel: onCancelInfo,
    onOk: onOkInfo,
    show: showInfo,
    message: messageInfo,
  } = useModal();

  // qortBalance per AT address, from the REST tradeoffers endpoint, lookups of
  // new offers and the check before a buy (the websocket feed does not include
  // it).
  const [offerBalances, setOfferBalances] = useState<Record<string, string>>({});

  // Show an offer only when its trade AT is known to hold the QORT it offers,
  // plus the AT fees to lock and redeem the trade (Core's TradeBacking rule),
  // and its trade timeout is at least 60 minutes. The offers websocket sends
  // no qortBalance, so an offer stays hidden until its balance is known: a
  // fake offer's AT holds a fraction of what it advertises. Hidden offers are
  // counted for the note under the grid.
  const { offersWithinQortBalance, hiddenOffers } = useMemo(() => {
    const shown: typeof offers = [];
    const hidden = { shortTimeout: 0, unchecked: 0, unbacked: 0 };
    for (const item of offers) {
      const reason = whyOfferIsHidden({
        qortAmount: item?.qortAmount,
        qortBalance: offerBalances[item?.qortalAtAddress] ?? item?.qortBalance,
        tradeTimeout: item?.tradeTimeout,
      });
      if (reason) hidden[reason] += 1;
      else shown.push(item);
    }
    return { offersWithinQortBalance: shown, hiddenOffers: hidden };
  }, [offers, offerBalances]);

  const hiddenOffersNote = [
    hiddenOffers.unbacked === 1 &&
      "1 offer is hidden: its trade AT doesn't hold the QORT it offers.",
    hiddenOffers.unbacked > 1 &&
      `${hiddenOffers.unbacked} offers are hidden: their trade ATs don't hold the QORT they offer.`,
    hiddenOffers.shortTimeout === 1 &&
      `1 offer is hidden: its trade timeout is under ${MIN_TRADE_TIMEOUT_MINUTES} minutes, too short for a safe trade.`,
    hiddenOffers.shortTimeout > 1 &&
      `${hiddenOffers.shortTimeout} offers are hidden: their trade timeouts are under ${MIN_TRADE_TIMEOUT_MINUTES} minutes, too short for a safe trade.`,
    hiddenOffers.unchecked === 1 &&
      "1 offer is hidden until its balance is checked.",
    hiddenOffers.unchecked > 1 &&
      `${hiddenOffers.unchecked} offers are hidden until their balances are checked.`,
  ]
    .filter(Boolean)
    .join(" ");

  const offersWithoutOngoing = useMemo(() => {
    return offersWithinQortBalance.filter(
      (item) => !listOfOngoingTradesAts.includes(item.qortalAtAddress)
    );
  }, [listOfOngoingTradesAts, offersWithinQortBalance]);

  // Drop any selections that are no longer visible (e.g. balance changed)
  useEffect(() => {
    setSelectedOffers((prev: any[]) => {
      const next = prev.filter((offer) =>
        offersWithinQortBalance.some(
          (item) => item.qortalAtAddress === offer.qortalAtAddress
        )
      );
      return next.length === prev.length ? prev : next;
    });
  }, [offersWithinQortBalance]);
  const initiatedFetchPresence = useRef(false);
  const initiatedFetchPresenceSocket = useRef(false);
  const [isShowBuyInProgress, setIsShowBuyInProgress] = useState(null);
  const socketRef = useRef(null);
  const socketPresenceRef = useRef(null);
  const [selectedOffer, setSelectedOffer] = useState<any>(null);
  const [selectedOffers, setSelectedOffers] = useState<any>([]);
  const [record, setRecord] = useState(null);
  const tradePresenceTxns = useRef<any[]>([]);
  const offeringTrades = useRef<any[]>([]);
  const blockedTradesList = useRef([]);
  const gridRef = useRef<any>(null);
  const [openShowOfferDetails, setOpenShowOfferDetails] = useState(null)
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<any>(null);
  const BuyButton = () => {
    return <BuyOrderBtn onClick={buyOrder}>BUY</BuyOrderBtn>;
  };

  const defaultColDef = {
    resizable: true, // Make columns resizable by default
    sortable: true, // Make columns sortable by default
    suppressMovable: true, // Prevent columns from being movable
  };

  const getName = async (address) => {
    try {
      const response = await fetch("/names/address/" + address);
      const nameData = await response.json();
      if (nameData?.length > 0) {
        setQortalNames((prev) => {
          return {
            ...prev,
            [address]: nameData[0].name,
          };
        });
      } else {
        setQortalNames((prev) => {
          return {
            ...prev,
            [address]: null,
          };
        });
      }
    } catch (error) {
      // error
    }
  };

  const restartTradeOffers = () => {
    if (socketRef.current) {
      socketRef.current.close(1000, "forced"); // Close with a custom reason
      socketRef.current = null;
    }
    offeringTrades.current = [];
    setOffers([]);
    setSelectedOffer(null);
  };

  const restartPresence = () => {
    if (socketPresenceRef.current) {
      socketPresenceRef.current.close(1000, "forced"); // Close with a custom reason
      socketPresenceRef.current = null;
    }
  };



  const columnDefs: ColDef[] = useMemo(() => {
    return [
      {
        headerCheckboxSelection: true, // Adds a checkbox in the header for selecting all rows
        // checkboxSelection: true, // Adds checkboxes in each row for selection
        checkboxSelection: true, // disable default, we're rendering it manually
        headerName: "", // You can customize the header name
        width: 100, // Adjust the width as needed
        pinned: "left", // Optional, to pin this column on the left
        resizable: false,
        suppressRowClickSelection: true,
        
        cellRenderer: (params) =>
          <SelectWithInfoCell {...params}  selectTradeForDetails={()=> {
            setOpenShowOfferDetails(params?.node?.data)
          }} />,
  // suppressRowClickSelection: true, // prevent whole row selection on click
      },
      {
        headerName: "QORT AMOUNT",
        field: "qortAmount",
        flex: 1, // Flex makes this column responsive
        minWidth: 150, // Ensure it doesn't shrink too much
        resizable: true,
      },
      {
        headerName: `${getCoinLabel()}/QORT`,
        valueGetter: (params) => {
          const amount = getQortAmount(params.data);
          const total = getForeignAmount(params.data);
          if (!amount || !total) return null;
          return total / amount;
        },
        sortable: true,
        sort: "asc",
        flex: 1, // Flex makes this column responsive
        minWidth: 150, // Ensure it doesn't shrink too much
        resizable: true,
      },
      {
        headerName: `Total ${getCoinLabel()} Value`,
        // Resolve via getter rather than `field`: the websocket feed sends
        // foreignAmount while the REST endpoint sends expectedForeignAmount.
        valueGetter: (params) => getForeignAmount(params.data),
        flex: 1, // Flex makes this column responsive
        minWidth: 150, // Ensure it doesn't shrink too much
        resizable: true,
      },
      {
        headerName: "Seller",
        field: "qortalCreator",
        flex: 1, // Flex makes this column responsive
        minWidth: 300, // Ensure it doesn't shrink too much
        resizable: true,
        valueGetter: (params) => {
          if (params?.data?.qortalCreator) {
            if (qortalNames[params?.data?.qortalCreator]) {
              return qortalNames[params?.data?.qortalCreator];
            } else if (qortalNames[params?.data?.qortalCreator] === undefined) {
              getName(params?.data?.qortalCreator);

              return params?.data?.qortalCreator;
            } else {
              return params?.data?.qortalCreator;
            }
          }
        },
      },
    ];
  }, [qortalNames, getCoinLabel]);

  // const onRowClicked = (event: any) => {
  //   if(listOfOngoingTradesAts.includes(event.data.qortalAtAddress)) return
  //   setSelectedOffer(event.data)

  // };

  const restartTradePresenceWebSocket = () => {
    restartPresence();
    setTimeout(() => initTradePresenceWebSocket(true), 50);
  };

  const getNewBlockedTrades = async () => {
    const unconfirmedTransactionsList = async () => {
      const unconfirmedTransactionslUrl = `/transactions/unconfirmed?txType=MESSAGE&limit=0&reverse=true`;

      var addBlockedTrades = JSON.parse(
        localStorage.getItem("failedTrades") || "[]"
      );

      await fetch(unconfirmedTransactionslUrl)
        .then((response) => {
          return response.json();
        })
        .then((data) => {
          data.map((item: any) => {
            const unconfirmedNessageTimeDiff = Date.now() - item.timestamp;
            const timeOneHour = 60 * 60 * 1000;
            if (Number(unconfirmedNessageTimeDiff) > Number(timeOneHour)) {
              const addBlocked = {
                timestamp: item.timestamp,
                recipient: item.recipient,
              };
              addBlockedTrades.push(addBlocked);
            }
          });
          localStorage.setItem(
            "failedTrades",
            JSON.stringify(addBlockedTrades)
          );
          blockedTradesList.current = JSON.parse(
            localStorage.getItem("failedTrades") || "[]"
          );
        });
    };

    await unconfirmedTransactionsList();

    const filterUnconfirmedTransactionsList = async () => {
      let cleanBlockedTrades = blockedTradesList.current.reduce(
        (newArray, cut: any) => {
          if (
            cut &&
            !newArray.some((obj: any) => obj.recipient === cut.recipient)
          ) {
            newArray.push(cut);
          }
          return newArray;
        },
        [] as any[]
      );
      localStorage.setItem("failedTrades", JSON.stringify(cleanBlockedTrades));
      blockedTradesList.current = JSON.parse(
        localStorage.getItem("failedTrades") || "[]"
      );
    };

    await filterUnconfirmedTransactionsList();
    processOffersWithPresence();
  };

  const executeGetNewBlockTrades = useCallback(() => {
    getNewBlockedTrades();
  }, []);

  useEffect(() => {
    subscribeToEvent("execute-get-new-block-trades", executeGetNewBlockTrades);

    return () => {
      unsubscribeFromEvent(
        "execute-get-new-block-trades",
        executeGetNewBlockTrades
      );
    };
  }, []);

  const processOffersWithPresence = () => {
    if (offeringTrades.current === null) return;
    async function asyncForEach(array: any, callback: any) {
      for (let index = 0; index < array.length; index++) {
        await callback(array[index], index, array);
      }
    }

    // Only offers with a live trade presence are genuine, still-active orders.
    // This is the original activity rule and must stay strict: offers without
    // presence data are stale ATs that can no longer be filled.
    const filterOffersUsingTradePresence = (offeringTrade: any) => {
      return offeringTrade.tradePresenceExpiry > Date.now();
    };

    const startOfferPresenceMapping = async () => {
      if (tradePresenceTxns.current) {
        for (const tradePresence of tradePresenceTxns.current) {
          const offerIndex = offeringTrades.current.findIndex(
            (offeringTrade) =>
              offeringTrade.qortalCreatorTradeAddress ===
              tradePresence.tradeAddress
          );
          if (offerIndex !== -1) {
            offeringTrades.current[offerIndex].tradePresenceExpiry =
              tradePresence.timestamp;
          }
        }
      }

      let filteredOffers =
        offeringTrades.current?.filter((offeringTrade) =>
          filterOffersUsingTradePresence(offeringTrade)
        ) || [];
      let tradesPresenceCleaned: any[] = filteredOffers;

      blockedTradesList.current.forEach((item: any) => {
        const toDelete = item.recipient;
        tradesPresenceCleaned =
          tradesPresenceCleaned?.filter((el) => {
            return el.qortalCreatorTradeAddress !== toDelete;
          }) || [];
      });

      if (tradesPresenceCleaned) {
        updateGridData(tradesPresenceCleaned);
      }
    };

    startOfferPresenceMapping();
  };

  const restartTradeOffersWebSocket = () => {
    setTimeout(() => initTradeOffersWebSocket(true), 50);
  };

  const initTradePresenceWebSocket = (restarted = false) => {
    if (socketPresenceRef.current) return;
    let socketTimeout: any;
    let socketLink;
    if (isUsingGateway) {
      socketLink = `wss://appnode.qortal.org/websockets/crosschain/tradepresence`;
    } else {
      socketLink = `${
        window.location.protocol === "https:" ? "wss:" : "ws:"
      }//${baseLocalHost}/websockets/crosschain/tradepresence`;
    }

    socketPresenceRef.current = new WebSocket(socketLink);
    socketPresenceRef.current.onopen = () => {
      setTimeout(pingSocket, 50);
    };
    socketPresenceRef.current.onmessage = (e) => {
      tradePresenceTxns.current = !initiatedFetchPresenceSocket.current
        ? JSON.parse(e.data)
        : [...tradePresenceTxns.current, ...JSON.parse(e.data)];
      initiatedFetchPresenceSocket.current = true;
      processOffersWithPresence();
      restarted = false;
    };
    socketPresenceRef.current.onclose = (event) => {
      clearTimeout(socketTimeout);
      if (event.reason === "forced") {
        return;
      }
      socketPresenceRef.current = null;
      restartTradePresenceWebSocket();
    };
    socketPresenceRef.current.onerror = (e) => {
      clearTimeout(socketTimeout);
      // Release the reference so a retry can actually reconnect.
      socketPresenceRef.current = null;
      restartTradePresenceWebSocket();
    };
    const pingSocket = () => {
      socketPresenceRef.current.send("ping");
      socketTimeout = setTimeout(pingSocket, 295000);
    };
  };

  const initTradeOffersWebSocket = (restarted = false) => {
    if (socketRef.current) return;
    let socketTimeout: any;

    let socketLink;
    if (isUsingGateway) {
      socketLink = `wss://appnode.qortal.org/websockets/crosschain/tradeoffers?foreignBlockchain=${selectedCoin}&includeHistoric=true`;
    } else {
      socketLink = `${
        window.location.protocol === "https:" ? "wss:" : "ws:"
      }//${baseLocalHost}/websockets/crosschain/tradeoffers?foreignBlockchain=${selectedCoin}&includeHistoric=true`;
    }
    socketRef.current = new WebSocket(socketLink);
    socketRef.current.onopen = () => {
      setTimeout(pingSocket, 50);
    };
    socketRef.current.onmessage = (e) => {
      // Merge by AT address instead of concatenating: the REST snapshot also
      // populates offeringTrades, and blind concatenation duplicates every row.
      const byAddress = new Map<string, any>();
      for (const trade of offeringTrades.current || []) {
        if (trade?.foreignBlockchain === selectedCoin) {
          byAddress.set(trade.qortalAtAddress, trade);
        }
      }
      const unchecked: string[] = [];
      for (const trade of JSON.parse(e.data) || []) {
        if (trade?.foreignBlockchain === selectedCoin) {
          if (trade?.mode !== "OFFERING") {
            // Taken, cancelled or finished (the first message includes
            // finished trades): no longer on offer.
            byAddress.delete(trade.qortalAtAddress);
            continue;
          }
          const existing = byAddress.get(trade.qortalAtAddress);
          byAddress.set(trade.qortalAtAddress, { ...existing, ...trade });
          if (existing?.qortBalance === undefined) {
            unchecked.push(trade.qortalAtAddress);
          }
        }
      }
      offeringTrades.current = Array.from(byAddress.values());
      restarted = false;
      processOffersWithPresence();
      // A new offer arrives without its balance and stays hidden until it has
      // one, so look it up. A big batch, like the first message, waits for the
      // REST snapshot instead.
      if (unchecked.length > 0 && unchecked.length <= 10) {
        lookUpOfferBalances(unchecked);
      }
    };
    socketRef.current.onclose = (event) => {
      clearTimeout(socketTimeout);
      socketRef.current = null;
      if (event.reason === "forced") {
        return;
      }
      restartTradeOffersWebSocket();
    };
    socketRef.current.onerror = (e) => {
      clearTimeout(socketTimeout);
      // Release the reference so a retry can actually reconnect.
      socketRef.current = null;
    };
    const pingSocket = () => {
      socketRef.current.send("ping");
      socketTimeout = setTimeout(pingSocket, 295000);
    };
  };

  useEffect(() => {
    if(isUsingGateway === null) return
    blockedTradesList.current = JSON.parse(
      localStorage.getItem("failedTrades") || "[]"
    );
    if (!initiatedFetchPresence.current) {
      initiatedFetchPresence.current = true;
      initTradePresenceWebSocket();
    }
    getNewBlockedTrades();
    const intervalBlockTrades = setInterval(() => {
      initiatedFetchPresenceSocket.current = false;
      restartPresence();
      initTradePresenceWebSocket();
      getNewBlockedTrades();
    }, 150000);

    return () => {
      clearInterval(intervalBlockTrades);
    };
  }, [isUsingGateway]);

  useEffect(() => {
    if(isUsingGateway === null) return
    if (selectedCoin === null) return;
    restartTradeOffers();
    setTimeout(() => {
      initTradeOffersWebSocket();
    }, 500);
    return () => {
      if (socketRef.current) {
        socketRef.current.close(1000, "forced");
      }
    };
  }, [isUsingGateway, selectedCoin]);

  // The tradeoffers websocket payload omits qortBalance and presence expiry,
  // so pull the authoritative snapshot from the REST endpoint. This also keeps
  // the market usable if the websocket cannot connect at all.
  useEffect(() => {
    if (isUsingGateway === null) return;
    if (!selectedCoin) return;
    let cancelled = false;
    let interval: any;

    const fetchOffersSnapshot = async () => {
      // Prefer the local/custom node, but fall back to the public gateway: when
      // running the dev server the relative URL does not resolve to a node.
      const bases = isUsingGateway
        ? ["https://appnode.qortal.org"]
        : ["", "https://appnode.qortal.org"];

      for (const base of bases) {
        try {
          const response = await fetch(
            `${base}/crosschain/tradeoffers?foreignBlockchain=${selectedCoin}`
          );
          if (!response.ok) continue;
          const data = await response.json();
          if (cancelled || !Array.isArray(data)) return;

          setOfferBalances(() => {
            const balances: Record<string, string> = {};
            data.forEach((offer: any) => {
              if (offer?.qortalAtAddress) {
                balances[offer.qortalAtAddress] = offer.qortBalance;
              }
            });
            return balances;
          });

          // The REST payload calls the foreign total expectedForeignAmount,
          // while the grid and websocket feed use foreignAmount. It also
          // exposes the presence expiry as creatorPresenceExpiry, which maps
          // onto the tradePresenceExpiry the activity filter reads.
          const normalized = data
            .filter((offer: any) => offer?.foreignBlockchain === selectedCoin)
            .map((offer: any) => ({
              ...offer,
              foreignAmount:
                offer?.foreignAmount ?? offer?.expectedForeignAmount,
              tradePresenceExpiry:
                offer?.tradePresenceExpiry ?? offer?.creatorPresenceExpiry,
            }));

          offeringTrades.current = normalized;
          // Go through the presence pipeline rather than setOffers directly:
          // only that path applies the active-order filtering.
          processOffersWithPresence();
          return;
        } catch (error) {
          // Try the next base.
        }
      }
    };

    fetchOffersSnapshot();
    interval = setInterval(fetchOffersSnapshot, 60000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isUsingGateway, selectedCoin]);

  const selectedTotalLTC = useMemo(() => {
    return selectedOffers.reduce((acc: number, curr: any) => {
      return acc + (getForeignAmount(curr) || 0);
    }, 0);
  }, [selectedOffers]);

  // Reads the balance of offers that arrived on the websocket, so a new offer
  // shows as soon as its AT is known to hold what it offers.
  const lookUpOfferBalances = async (atAddresses: string[]) => {
    const found: Record<string, string> = {};
    await Promise.all(
      atAddresses.map(async (atAddress) => {
        const trade = await getFromNode(
          `/crosschain/trade/${encodeURIComponent(atAddress)}`,
          isUsingGateway
        );
        if (
          trade?.qortalAtAddress === atAddress &&
          toUnits(trade?.qortBalance) !== null
        ) {
          found[atAddress] = trade.qortBalance;
        }
      })
    );
    if (Object.keys(found).length > 0) {
      setOfferBalances((prev) => ({ ...prev, ...found }));
    }
  };

  // Reads every offer again right before buying, as Core's
  // TradeBacking.currentOffer() does: an offer can be taken, changed or
  // underfunded after the list was loaded. Returns the offers that can't be
  // bought, with the reason.
  const checkOffersBeforeBuy = async (offersToBuy: OfferRow[]) => {
    const balances: Record<string, string> = {};
    const refused: { offer: OfferRow; reason: string }[] = [];
    await Promise.all(
      offersToBuy.map(async (offer) => {
        const atAddress = offer?.qortalAtAddress;
        const path = encodeURIComponent(atAddress);
        const [trade, at] = await Promise.all([
          getFromNode(`/crosschain/trade/${path}`, isUsingGateway),
          getFromNode(`/at/${path}`, isUsingGateway),
        ]);
        if (
          trade?.qortalAtAddress === atAddress &&
          toUnits(trade?.qortBalance) !== null
        ) {
          balances[atAddress] = trade.qortBalance;
        }
        const reason = whyOfferCannotBeBought(
          {
            qortalAtAddress: atAddress,
            qortAmount: offer?.qortAmount,
            foreignAmount: offer?.foreignAmount ?? offer?.expectedForeignAmount,
            tradeTimeout: offer?.tradeTimeout,
          },
          trade,
          at,
          selectedCoin
        );
        if (reason) refused.push({ offer, reason });
      })
    );
    if (Object.keys(balances).length > 0) {
      setOfferBalances((prev) => ({ ...prev, ...balances }));
    }
    return refused;
  };

  const buyOrder = async () => {
    try {
      if (+foreignCoinBalance < +selectedTotalLTC.toFixed(4)) {
        setOpen(true);
        setInfo({
          type: "error",
          message: `You don't have enough ${getCoinLabel()} or your balance was not retrieved`,
        });
        return;
      }

      if (selectedOffers?.length < 1) return;

      setIsShowBuyInProgress({ status: "buying" });

      // setOpen(true)
      // setInfo({
      //   type: 'info',
      //   message: "Attempting to submit buy order. Please wait..."
      // })
      const listOfATs = selectedOffers;
      const refusedOffers = await checkOffersBeforeBuy(listOfATs);
      if (refusedOffers.length > 0) {
        // Take them off the list until the next snapshot, and buy nothing.
        const refusedAts = new Set(
          refusedOffers.map(({ offer }) => offer?.qortalAtAddress)
        );
        offeringTrades.current = (offeringTrades.current || []).filter(
          (trade) => !refusedAts.has(trade?.qortalAtAddress)
        );
        processOffersWithPresence();
        setIsShowBuyInProgress({
          status: "error",
          message: [
            `Nothing was bought. ${
              refusedOffers.length === 1 ? "This offer" : "These offers"
            } can't be bought:`,
            ...refusedOffers.map(
              ({ offer, reason }) =>
                `${getQortAmount(offer)} QORT for ${getForeignAmount(
                  offer
                )} ${getCoinLabel()}: ${reason}.`
            ),
          ].join("\n"),
        });
        return;
      }
      const response = await qortalRequestWithTimeout(
        {
          action: "CREATE_TRADE_BUY_ORDER",
          crosschainAtInfo: listOfATs,
          foreignBlockchain: selectedCoin,
        },
        900000
      );

      if (response?.error) {
        setIsShowBuyInProgress({
          status: "error",
          message: response?.error || "Failed to submit trade order.",
        });
        //   setOpen(true)
        // setInfo({
        //   type: 'error',
        //   message: response?.error || "Failed to submit trade order."
        // })
        return;
      }
      if (response?.extra?.atAddresses) {
        setIsShowBuyInProgress({ status: "success" });
        setSelectedOffers([]);
        const transactionData = {
          qortalAtAddresses: response?.extra?.atAddresses,
          qortAddress: response?.extra?.senderAddress,
          node: response?.extra?.node,
          status: response?.extra?.status
            ? response?.extra?.status
            : response.callResponse === true
            ? "trade-ongoing"
            : "trade-failed",
          encryptedMessageToBase58: response?.encryptedMessageToBase58,
          chatSignature: response?.chatSignature,
          sender: response?.extra?.senderAddress,
          senderPublicKey: response?.extra?.senderPublicKey,
          reference: response?.callResponse?.reference,
        };

        // Update transactions in IndexedDB
        const result = await updateTransactionInDB(transactionData);
        setOpen(true);
        setInfo({
          type: "success",
          message: "Submitted Order",
        });
        fetchOngoingTransactions();
        if (isUsingGateway) {
          setRecord(transactionData);
          await showInfo({
            message: `Keep a record of your order in case your trade gets stuck`,
          });
        }
      }
    } catch (error) {
      setIsShowBuyInProgress({
        status: "error",
        message:
          error?.error || error?.message || "Failed to submit trade order.",
      });
      // setOpen(true)
      // setInfo({
      //   type: 'error',
      //   message: error?.error || error?.message || "Failed to submit trade order."
      // })
      // console.error(error)
    }
  };

  const getRowStyle = (
    params: RowClassParams<any, any>
  ): RowStyle | undefined => {
    if (listOfOngoingTradesAts.includes(params.data.qortalAtAddress)) {
      return { background: "#D9D9D91A" };
    }
    if (params.data.qortalAtAddress === selectedOffer?.qortalAtAddress) {
      return { background: "#6D94F533" };
    }
    return undefined;
  };
  // const onGridReady = (params) => {
  //   const allColumnIds = params.columnApi.getAllColumns().map(col => col.getColId());
  //   params.columnApi.autoSizeColumns(allColumnIds, false);
  // };

  const onSelectionChanged = (event: any) => {
    const selectedRows = event.api.getSelectedRows();

    setSelectedOffers([...selectedRows]); // Set all selected rows
  };

  const onRowClicked = (event: any) => {
    if (listOfOngoingTradesAts.includes(event.data.qortalAtAddress)) return;
    const selectedRows = gridRef.current?.api.getSelectedRows();
    setSelectedOffers([...selectedRows]); // Always spread the array to ensure state updates correctly
  };

  const updateGridData = (newData: any) => {
    // Don't gate on gridRef: the grid may not have mounted yet, and dropping
    // the first payload leaves the market empty.
    setOffers(newData);
  };

  const getRowId = useCallback(function (params: any) {
    return String(params.data.qortalAtAddress);
  }, []);

  const selectedTotalQORT = useMemo(() => {
    return selectedOffers.reduce((acc: number, curr: any) => {
      return acc + (+curr.qortAmount || 0); // Ensure qortAmount is defined
    }, 0);
  }, [selectedOffers]);

  const onGridReady = useCallback((params: any) => {
    params.api.sizeColumnsToFit(); // Adjust columns to fit the grid width
    const allColumnIds = params.columnApi
      .getAllColumns()
      .map((col: any) => col.getColId());
    params.columnApi.autoSizeColumns(allColumnIds); // Automatically adjust the width to fit content
  }, []);

  const handleClose = (
    event?: React.SyntheticEvent | Event,
    reason?: SnackbarCloseReason
  ) => {
    if (reason === "clickaway") {
      return;
    }

    setOpen(false);
    setInfo(null);
  };

  return (
    <MainContainer>
      <div
        className="ag-theme-alpine-dark"
        style={{ height: 400, width: "100%" }}
      >
        <AgGridReact
          ref={gridRef}
          columnDefs={columnDefs}
          defaultColDef={defaultColDef}
          rowData={offersWithoutOngoing}
          onRowClicked={onRowClicked}
          onSelectionChanged={onSelectionChanged}
          getRowStyle={getRowStyle}
          autoSizeStrategy={autoSizeStrategy}
          rowSelection={selectedCoin === "PIRATECHAIN" ? "single" : "multiple"} // Enable multi-select
          rowMultiSelectWithClick={true}
          suppressHorizontalScroll={false} // Allow horizontal scroll on mobile if needed
          suppressCellFocus={true} // Prevents cells from stealing focus in mobile
          // pagination={true}
          // paginationPageSize={10}
          onGridReady={onGridReady}
          //  domLayout='autoHeight'
          getRowId={(params) => params.data.qortalAtAddress} // Ensure rows have unique IDs
        />
        {/* {selectedOffer && (
        <Button onClick={buyOrder}>Buy</Button>

      )} */}
      </div>
      {hiddenOffersNote && (
        <Typography sx={{ fontSize: "14px", color: "gray", marginTop: "8px" }}>
          {hiddenOffersNote}
        </Typography>
      )}
      <div
        style={{
          height: "120px",
        }}
      />
      <BuyContainer>
        <BuyContainerDivider />
        <Box
          sx={{
            display: "flex",
            gap: "5px",
            flexDirection: "column",
            width: "100%",
          }}
        >
          <Typography
            sx={{
              fontSize: "16px",
              color: "white",
              width: "calc(100% - 75px)",
            }}
          >
            {selectedTotalQORT?.toFixed(3)} QORT
          </Typography>
          <Box
            sx={{
              display: "flex",
              gap: "20px",
              alignItems: "center",
              width: "calc(100% - 75px)",
            }}
          >
            <Typography
              sx={{
                fontSize: "16px",
                color: selectedTotalLTC > foreignCoinBalance ? "red" : "white",
              }}
            >
              <span>{selectedTotalLTC?.toFixed(4)}</span>{" "}
              <span
                style={{
                  marginLeft: "auto",
                }}
              >{`${getCoinLabel()} `}</span>
            </Typography>
          </Box>
          <Typography
            sx={{
              fontSize: "16px",
              color: "white",
            }}
          >
            <span>{foreignCoinBalance?.toFixed(4)}</span>{" "}
            <span
              style={{
                marginLeft: "auto",
              }}
            >
              {`${getCoinLabel()} `} balance
            </span>
          </Typography>
        </Box>
        {BuyButton()}
      </BuyContainer>
      <Snackbar
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        open={open}
        onClose={handleClose}
      >
        <Alert
          onClose={handleClose}
          severity={info?.type}
          variant="filled"
          sx={{ width: "100%" }}
        >
          {info?.message}
        </Alert>
      </Snackbar>
      {isShowInfo && (
        <Dialog
          open={isShowInfo}
          aria-labelledby="alert-dialog-title"
          aria-describedby="alert-dialog-description"
        >
          <DialogTitle id="alert-dialog-title">{"Download record"}</DialogTitle>
          <DialogContent>
            <DialogContentText
              id="alert-dialog-description"
              sx={{
                color: "white",
              }}
            >
              {messageInfo.message}
            </DialogContentText>
            <Button
              onClick={async () => {
                try {
                  const fileName = "traderecord_" + Date.now() + "_" + ".json";
                  const dataString = JSON.stringify(record);
                  const blob = new Blob([dataString], {
                    type: "application/json",
                  });
                  await qortalRequest({
                    action: "SAVE_FILE",
                    filename: fileName,
                    blob,
                  });
                } catch (error) {}
              }}
            >
              Save Record
            </Button>
          </DialogContent>
          <DialogActions>
            <Button variant="contained" onClick={onOkInfo} autoFocus>
              Close
            </Button>
          </DialogActions>
        </Dialog>
      )}
      {isShowBuyInProgress && (
        <Dialog
          open={isShowBuyInProgress}
          aria-labelledby="alert-dialog-title"
          aria-describedby="alert-dialog-description"
          PaperProps={{
            style: {
              backgroundColor: "rgb(39, 40, 44)",
              background: "rgb(39, 40, 44)",
            },
          }}
        >
          <DialogContent
            sx={{
              width: "450px",
              height: "450px",
              maxHeight: "calc(90vh - 55px)",
              maxWidth: "90%",
              background: "rgb(39, 40, 44)",
              overflow: "auto",
            }}
          >
            {isShowBuyInProgress?.status === "error" && (
              <Box>
                <Typography>
                  <ErrorIcon
                    sx={{
                      color: "red",
                    }}
                  />
                  {` Failed to submit buy order.`}
                </Typography>
                <Spacer height="20px" />
                <Typography sx={{ whiteSpace: "pre-line" }}>
                  {isShowBuyInProgress?.message}
                </Typography>
              </Box>
            )}
            {isShowBuyInProgress?.status === "success" && (
              <Box>
                <Typography>
                  <CheckCircleIcon
                    sx={{
                      color: "green",
                    }}
                  />
                  {` Successfully submitted order.`}
                </Typography>
                <Spacer height="20px" />
                <Typography>
                  You can see the progress of your order in the "Pending" table.
                </Typography>
                <Spacer height="20px" />
                <Typography>
                  Note: Submission of an order does not necessarily mean that
                  your submission will be the one completing the order. Another
                  account may have submitted it before you.
                </Typography>
              </Box>
            )}
            {isShowBuyInProgress?.status === "buying" && (
              <Box>
                <Typography>
                  <Hourglass
                    visible={true}
                    height="25"
                    width="25"
                    ariaLabel="hourglass-loading"
                    wrapperStyle={{}}
                    wrapperClass=""
                    colors={["#306cce", "#72a1ed"]}
                  />
                  {` Attempting to submit buy order`}
                </Typography>
                <Spacer height="20px" />
                <Typography>
                  Please do not leave this application until there is a
                  response. Please wait!
                </Typography>
                <Spacer height="20px" />
                {isUsingGateway && (
                  <>
                    <Typography>
                      Using gateway: might take up to 3 minutes to submit the
                      buy order.
                    </Typography>
                    <Spacer height="20px" />
                    <Box
                      sx={{
                        width: "100%",
                        display: "flex",
                        justifyContent: "center",
                      }}
                    >
                      <CountdownCircleTimer
                        isPlaying
                        duration={180}
                        colors={["#004777", "#F7B801", "#A30000", "#A30000"]}
                        colorsTime={[7, 5, 2, 0]}
                        onComplete={() => {
                          //nothing
                        }}
                        size={60}
                        strokeWidth={4}
                      >
                        {({ remainingTime }) => (
                          <Typography>{remainingTime}</Typography>
                        )}
                      </CountdownCircleTimer>
                    </Box>
                  </>
                )}
              </Box>
            )}
          </DialogContent>
          <DialogActions
            sx={{
              background: "rgb(39, 40, 44)",
            }}
          >
            <Button
              disabled={isShowBuyInProgress?.status === "buying"}
              variant="outlined"
              onClick={() => {
                setIsShowBuyInProgress(null);
              }}
              autoFocus
            >
              Close
            </Button>
          </DialogActions>
        </Dialog>
      )}
       <Dialog
          open={!!openShowOfferDetails}
          aria-labelledby="alert-dialog-title"
          aria-describedby="alert-dialog-description"
          PaperProps={{
            style: {
              backgroundColor: "rgb(39, 40, 44)",
              background: "rgb(39, 40, 44)",
            },
          }}
        >
          <DialogTitle
            sx={{
              maxHeight: "calc(90vh - 55px)",
              maxWidth: "90%",
              background: "rgb(39, 40, 44)",
              overflow: "auto",
            }}
          >
            <Typography variant="subtitle1">
              {`Buy ${getQortAmount(openShowOfferDetails)} QORT @ ${getForeignAmount(
                openShowOfferDetails
              )} ${getCoinLabel() || ""}`}
            </Typography>
          </DialogTitle>
          <IconButton
          aria-label="close"
          onClick={()=> setOpenShowOfferDetails(null)}
          sx={{ position: "absolute", right: 8, top: 8, color: "#fff" }}
        >
          <CloseIcon />
        </IconButton>
          <DialogContent dividers sx={{ borderColor: "#333" }}>
        <TradeRow enableSlice enableCopy label="Seller" value={openShowOfferDetails?.qortalCreator} extra={qortalNames[openShowOfferDetails?.qortalCreator]} />
        <TradeRow label="Amount" value={`${getQortAmount(openShowOfferDetails)} QORT`} />
        <TradeRow label="Total" value={`${getForeignAmount(openShowOfferDetails)} ${getCoinLabel()}`} />
        <TradeRow label="Price" value={`${getForeignAmount(openShowOfferDetails) / getQortAmount(openShowOfferDetails)} ${getCoinLabel()}/QORT`} />
        <TradeRow enableSlice enableCopy label="AT Address" value={openShowOfferDetails?.qortalAtAddress} />
      </DialogContent>
          <DialogActions
            sx={{
              background: "rgb(39, 40, 44)",
            }}
          >
            <Button
              variant="outlined"
              onClick={() => {
                setOpenShowOfferDetails(null)
              }}
              autoFocus
            >
              Close
            </Button>
          </DialogActions>
        </Dialog>
    </MainContainer>
  );
};

const TradeRow = ({
  label,
  value,
  extra,
  enableSlice,
  enableCopy
}: {
  label: string;
  value: string;
  extra?: string;
  enableSlice?: boolean
  enableCopy?: boolean
}) => (
  <Box
    sx={{
      display: "flex",
      flexDirection: "column",
      mb: 2,
    }}
  >
    <Typography variant="caption" color="gray">
      {label}
    </Typography>

    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        flexWrap: "wrap",
      }}
    >
      <Typography variant="body2" sx={{ fontWeight: 500 }}>
        {enableSlice && value?.length > 18 ? value?.slice(0, 6) + "..." + value.slice(-4) : value}
      </Typography>
      {enableCopy && (
          <Tooltip title="Copy">
          <IconButton size="small" onClick={() => copyToClipboard(value)}>
            <ContentCopyIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
      {extra && (
        <Typography variant="body2" color="gray">
          {extra}
        </Typography>
      )}
    </Box>
  </Box>
);


const SelectWithInfoCell = ({selectTradeForDetails}) => {

  const handleInfoClick = (e: React.MouseEvent) => {
    e.stopPropagation(); // Prevents row selection
    selectTradeForDetails()
    // alert(`Info for ${data.qortalAtAddress}`); // Replace with your own UI
  };

 

  return (
    <div className="ag-cell-ignore-selection" style={{ display: "flex", alignItems: "center", gap: 6 }}>
     
    
        <IconButton
          size="small"
          onClick={handleInfoClick}
          onClickCapture={(e) => {
            e.stopPropagation();
            handleInfoClick(e)
        }}
          onMouseDown={(e) => e.stopPropagation()} // 👈 this is key
          sx={{ minWidth: 0, padding: "0 4px" }}
        >
         <InfoOutlineIcon />
        </IconButton>

    </div>
  );
};