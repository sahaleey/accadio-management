export interface CashHandoverProposal {
  id: string;
  version: number;
  amountPaise: number;
  notes: string;
  status: "pending" | "confirmed" | "rejected" | "cancelled";
  requestedAt: string;
  reviewerName: string | null;
  reviewedAt: string | null;
  receivedPaise: number | null;
  reviewNotes: string | null;
  settlementId: string | null;
}
export interface RiderCollection {
  pendingHandoverPaise: number;
  availableHandoverPaise: number;
  handovers: CashHandoverProposal[];
  id: string;
  orderId: string;
  orderNumber: string;
  brand: string;
  branch: string;
  riderId: string;
  riderName: string;
  receiptId: string;
  method: "cash" | "upi" | "bank" | "card" | "prepaid";
  amountPaise: number;
  reference: string;
  paymentStatus: "pending" | "verified" | "rejected";
  rejectionReason: string | null;
  collectedAt: string;
  settledPaise: number;
  outstandingPaise: number;
  settlements: {
    id: string;
    amountPaise: number;
    receiverName: string;
    receivedAt: string;
    notes: string;
  }[];
}
export interface CollectionLedger {
  collections: RiderCollection[];
  balances: {
    riderId: string;
    riderName: string;
    brandId: string;
    brand: string;
    cashOutstanding: number;
  }[];
  page: number;
  total: number;
  pageSize: number;
  totals: {
    cashPendingHandover: number;
    cashReported: number;
    cashReceived: number;
    cashOutstanding: number;
    digitalPending: number;
  };
}
