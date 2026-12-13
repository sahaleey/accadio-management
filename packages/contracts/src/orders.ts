export const orderTypes = {
  delivery: "Delivery",
  pickup: "Counter pickup",
  branch: "Branch handover",
} as const;
export const paymentMethods = {
  cash: "Cash",
  upi: "UPI",
  bank: "Bank",
  card: "Card",
  prepaid: "Prepaid",
} as const;
export type OrderType = keyof typeof orderTypes;
export type PaymentMethod = keyof typeof paymentMethods;
export const orderStatuses = {
  draft: "Draft",
  submitted: "Awaiting Production",
  preparing: "In preparation",
  ready: "Ready for Packing",
  hold: "On hold",
  verified: "Packing verified",
  assigned: "Rider assigned",
  picked_up: "In rider custody",
  out: "On the way",
  arrived: "Arrived",
  delivered: "Delivered",
  failed: "Delivery failed",
  return_pending: "Return awaiting inspection",
  returned: "Return inspected",
  completed: "Fulfilment completed",
} as const;
export type OrderStatus = keyof typeof orderStatuses;
export interface DispatchAssignment {
  failureAt: string | null;
  failureCategory: string | null;
  failureReason: string | null;
  failureFromStatus: string | null;
  returnRequestedAt: string | null;
  returnReason: string | null;
  inspectedBy: string | null;
  inspectorName: string | null;
  inspectedAt: string | null;
  returnCondition: string | null;
  inspectionNotes: string | null;
  tripStartedAt: string | null;
  arrivedAt: string | null;
  deliveredAt: string | null;
  receiverName: string | null;
  id: string;
  riderId: string;
  riderName: string;
  assignedBy: string;
  assignerName: string;
  assignedAt: string;
  revision: number;
  vehicle: string;
  collectiblePaise: number;
  custodyBy: string | null;
  custodyAt: string | null;
  endedAt: string | null;
  endReason: string | null;
  receivedFrom: string | null;
}
export interface RiderDelivery {
  proofs: import("./proofs.ts").HandoverProof[];
  id: string;
  number: string;
  version: number;
  revision: number;
  status:
    | "assigned"
    | "picked_up"
    | "out"
    | "arrived"
    | "delivered"
    | "failed"
    | "return_pending"
    | "returned"
    | "completed";
  brand: string;
  fulfilmentBranch: string;
  dueAt: string;
  recipientName: string;
  recipientPhone: string;
  deliveryAddress: string;
  landmark: string;
  deliveryNotes: string;
  currentDuePaise: number;
  availableToCollectPaise: number;
  assignment: DispatchAssignment;
  lines: {
    id: string;
    flavour: string;
    weightLabel: string;
    quantity: number;
    packaging: string;
  }[];
}
export interface PackingCheck {
  id: string;
  revision: number;
  checkedBy: string;
  checkerName: string;
  checkedAt: string;
  verifiedBy: string | null;
  verifierName: string | null;
  verifiedAt: string | null;
  invalidatedAt: string | null;
  invalidationReason: string | null;
}
export interface PackingState {
  checks: PackingCheck[];
  hold: { reason: string; heldBy: string; heldName: string; at: string } | null;
}
export interface ProductionLine {
  lineId: string;
  state: "unassigned" | "assigned" | "in_progress" | "released";
  assigneeId: string | null;
  assigneeName: string | null;
  assignedBy: string | null;
  assignedAt: string | null;
  batch: string;
  ingredients: string;
  recordedBy: string | null;
  recordedName: string | null;
  recordedAt: string | null;
  makerId: string | null;
  makerName: string | null;
  releasedAt: string | null;
  releasedRevision: number | null;
}
export interface CakeLine {
  id: string;
  flavour: string;
  weightLabel: string;
  quantity: number | null;
  unitPricePaise: number | null;
  shape: string;
  designNotes: string;
  inscription: string;
  accessories: string;
  packaging: string;
}
export interface BookingDraft {
  type: OrderType;
  brandId: string;
  bookingBranchId: string;
  fulfilmentBranchId: string;
  customerName: string;
  customerPhone: string;
  recipientName: string;
  recipientPhone: string;
  deliveryAddress: string;
  landmark: string;
  productionNotes: string;
  deliveryNotes: string;
  internalNotes: string;
  dueDate: string;
  dueTime: string;
  designOrder: boolean;
  bulkOrder: boolean;
  deliveryChargePaise: number;
  discountPaise: number;
  lines: CakeLine[];
}
export interface OrderMoney {
  total: number | null;
  verified: number;
  pending: number;
  due: number | null;
}
export interface OrderReceipt {
  id: string;
  method: PaymentMethod;
  amountPaise: number;
  reference: string;
  status: "pending" | "verified" | "rejected";
  reportedBy: string;
  reporterName: string;
  reportedAt: string;
  reviewedBy: string | null;
  reviewerName: string | null;
  rejectionReason: string | null;
}
export interface OrderAsset {
  id: string;
  lineId: string | null;
  url: string;
  createdAt: string;
  byteSize: number;
}
export interface OrderEvent {
  id: string;
  action: string;
  actorName: string;
  note: string;
  at: string;
  version: number;
  productionRecord?: { batch: string; ingredients: string };
}
export interface OrderDetail {
  proofs: import("./proofs.ts").HandoverProof[];
  fulfilment: {
    completedBy: string | null;
    completedName: string | null;
    completedAt: string | null;
    handover: {
      revision: number;
      type: "pickup" | "branch";
      receiverName: string;
      receiverCapacity: "customer" | "authorized_person" | "branch_staff";
      notes: string;
      recordedBy: string;
      recorderName: string;
      at: string;
    } | null;
  };
  dispatch: DispatchAssignment[];
  packing: PackingState;
  id: string;
  number: string;
  type: OrderType;
  status: OrderStatus;
  version: number;
  revision: number;
  brand: string;
  bookingBranch: string;
  fulfilmentBranch: string;
  dueAt: string | null;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  production: {
    pendingAckRevision: number | null;
    amendments: {
      id: string;
      lineId: string;
      revision: number;
      oldInscription: string;
      newInscription: string;
      reason: string;
      changedBy: string;
      changedAt: string;
      acknowledgedBy: string | null;
      acknowledgedAt: string | null;
    }[];
    acceptedBy: string | null;
    acceptedName: string | null;
    acceptedAt: string | null;
    lines: ProductionLine[];
  };
  designOrder: boolean;
  bulkOrder: boolean;
  productionNotes: string;
  lines: Omit<CakeLine, "unitPricePaise">[];
  booking?: BookingDraft;
  money?: OrderMoney;
  receipts?: OrderReceipt[];
  assets: OrderAsset[];
  events: OrderEvent[];
}
export interface OrderSummary {
  id: string;
  number: string;
  type: OrderType;
  status: OrderStatus;
  brand: string;
  bookingBranch: string;
  fulfilmentBranch: string;
  dueAt: string | null;
  customerName?: string;
  lineCount: number;
  releasedCount: number;
  total?: number | null;
}
export interface DuplicateOrder {
  id: string;
  number: string;
  status: string;
  dueAt: string;
  type: OrderType;
}
export const emptyBooking = (): BookingDraft => ({
  type: "delivery",
  brandId: "",
  bookingBranchId: "",
  fulfilmentBranchId: "",
  customerName: "",
  customerPhone: "",
  recipientName: "",
  recipientPhone: "",
  deliveryAddress: "",
  landmark: "",
  productionNotes: "",
  deliveryNotes: "",
  internalNotes: "",
  dueDate: "",
  dueTime: "",
  designOrder: false,
  bulkOrder: false,
  deliveryChargePaise: 0,
  discountPaise: 0,
  lines: [],
});
export const newCakeLine = (): CakeLine => ({
  id: crypto.randomUUID(),
  flavour: "",
  weightLabel: "",
  quantity: 1,
  unitPricePaise: null,
  shape: "",
  designNotes: "",
  inscription: "",
  accessories: "",
  packaging: "",
});
export function bookingTotal(draft: BookingDraft): number | null {
  if (
    !draft.lines.length ||
    draft.lines.some(
      (line) => line.quantity === null || line.unitPricePaise === null,
    )
  )
    return null;
  const result =
    draft.lines.reduce(
      (sum, line) => sum + line.quantity! * line.unitPricePaise!,
      0,
    ) +
    draft.deliveryChargePaise -
    draft.discountPaise;
  return Number.isSafeInteger(result) ? result : null;
}
export const validPhone = (value: string) =>
  !value ||
  (/^\+?[\d ()-]+$/.test(value) &&
    /^\+?\d{7,15}$/.test(value.replace(/[ ()-]/g, "")));
export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T12:00:00+05:30");
  return (
    Number.isFinite(date.valueOf()) &&
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date) === value
  );
}
export function submissionErrors(
  draft: BookingDraft,
): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (key: string, message: string) => (errors[key] = [message]);
  if (!draft.customerName.trim())
    add("customerName", "Enter the customer or ordering name.");
  if (!draft.dueDate || !validDate(draft.dueDate))
    add("dueDate", "Choose a valid due date.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.dueTime))
    add("dueTime", "Choose a due time.");
  if (draft.type === "delivery") {
    if (!draft.recipientPhone || !validPhone(draft.recipientPhone))
      add(
        "recipientPhone",
        "Enter a valid recipient contact number for delivery.",
      );
    if (!draft.deliveryAddress.trim())
      add("deliveryAddress", "Enter the delivery address.");
  }
  if (!draft.lines.length) add("lines", "Add at least one cake line.");
  draft.lines.forEach((line, index) => {
    if (!line.flavour.trim())
      add(`lines.${index}.flavour`, "Enter the cake flavour.");
    if (!line.weightLabel.trim())
      add(`lines.${index}.weightLabel`, "Enter the cake weight.");
    if (line.quantity === null)
      add(`lines.${index}.quantity`, "Enter the quantity.");
    if (line.unitPricePaise === null)
      add(
        `lines.${index}.unitPricePaise`,
        "Enter the unit price, including zero for a free item.",
      );
  });
  const total = bookingTotal(draft);
  if (total !== null && total < 0)
    add("discountPaise", "The discount exceeds the order value.");
  return errors;
}
export function rupeesToPaise(value: string): number | null {
  if (value === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(value))
    throw new Error("Enter rupees with up to two decimal places.");
  const [whole, fraction = ""] = value.split(".");
  const number = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(number))
    throw new Error("This amount is too large.");
  return number;
}
export const formatMoney = (value: number | null | undefined) =>
  value == null
    ? "Not priced"
    : new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 2,
      }).format(value / 100);
