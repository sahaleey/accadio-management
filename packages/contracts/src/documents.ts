export interface DocumentBase {
  kind: "invoice" | "packing";
  number: string;
  orderId: string;
  orderNumber: string;
  revision: number;
  issuedAt: string;
  generatedAt: string;
  verifiedAt: string;
  branch: string;
  factory: string;
  dueAt: string;
  orderType: string;
}
export interface CustomerInvoice extends DocumentBase {
  kind: "invoice";
  customerName: string;
  customerPhone: string;
  lines: {
    flavour: string;
    weight: string;
    quantity: number;
    unitPricePaise: number;
    amountPaise: number;
  }[];
  money: {
    subtotalPaise: number;
    deliveryChargePaise: number;
    discountPaise: number;
    totalPaise: number;
    verifiedPaise: number;
    pendingPaise: number;
    duePaise: number;
  };
}
export interface InternalPackingSlip extends DocumentBase {
  kind: "packing";
  recipientName: string;
  recipientPhone: string;
  address: string;
  landmark: string;
  deliveryInstructions: string;
  bookedBy: string;
  preparedBy: string[];
  packedBy: string;
  verifiedBy: string;
  rider: string | null;
  custodyAcceptedBy: string | null;
  custodyAt: string | null;
  lines: {
    flavour: string;
    weight: string;
    quantity: number;
    shape: string;
    design: string;
    inscription: string;
    accessories: string;
    packaging: string;
    batch: string;
    maker: string;
  }[];
  handoverUrl: string;
  qrSvgDataUrl: string;
}
export type OrderDocument = CustomerInvoice | InternalPackingSlip;
