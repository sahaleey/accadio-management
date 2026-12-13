export interface ReportRow {
  id: string;
  number: string;
  type: string;
  status: string;
  branch: string;
  dueAt: string | null;
  cakeUnits: number;
  releasedLines: number;
  customerName?: string;
  customerPhone?: string;
  totalPaise?: number | null;
  verifiedPaise?: number;
  pendingPaise?: number;
  duePaise?: number | null;
}
export interface OperationsReport {
  rows: ReportRow[];
  total: number;
  page: number;
  pageSize: number;
  from: string;
  until: string;
  generatedAt: string;
  totals: {
    orders: number;
    completed: number;
    fulfilled: number;
    cakeUnits: number;
    releasedLines: number;
  };
  finance?: {
    orderValuePaise: number;
    fulfilledValuePaise: number;
    verifiedPaise: number;
    pendingPaise: number;
  };
  riderActivity?: {
    collections: number;
    receivedHandovers: number;
    pendingHandovers: number;
  };
}
export interface ReceivablesReport {
  rows: ReportRow[];
  total: number;
  page: number;
  pageSize: number;
  generatedAt: string;
  totals: {
    orders: number;
    orderValuePaise: number;
    verifiedPaise: number;
    pendingPaise: number;
    duePaise: number;
  };
}
