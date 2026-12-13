import type { Role } from "./index.ts";
import type { OrderStatus } from "./orders.ts";

export type DashboardRange = "today" | "7d" | "30d";
export type DashboardIcon =
  | "sales"
  | "orders"
  | "cakes"
  | "payments"
  | "due"
  | "truck"
  | "check"
  | "clock";
export interface DashboardMetric {
  label: string;
  value: number;
  money?: boolean;
  note: string;
  icon: DashboardIcon;
  href: string;
}
export interface DashboardData {
  role: Role;
  generatedAt: string;
  period: {
    range: DashboardRange;
    from: string;
    through: string;
    label: string;
  };
  metrics: DashboardMetric[];
  queue: {
    id: string;
    number: string;
    status: OrderStatus;
    dueAt: string | null;
    description: string;
    href: string;
  }[];
  pipeline: { status: OrderStatus; count: number }[];
  attention: {
    title: string;
    detail: string;
    count: number;
    href: string;
    severity: "warning" | "info";
  }[];
  stock?: {
    active: number;
    recipes: number;
    low: {
      id: string;
      name: string;
      stock: number;
      minimum: number;
      unit: string;
    }[];
    lowCount: number;
  };
  team?: { role: Role; active: number; pending: number }[];
  onDuty?: number;
  sales?: {
    trend: {
      date: string;
      amountPaise: number;
      orders: number;
      units: number;
    }[];
    products: { flavour: string; units: number; amountPaise: number }[];
    payments: { method: string; amountPaise: number }[];
    pendingPaise: number;
    cashOutstandingPaise: number;
    averagePaise: number;
    discountPaise: number;
    deliveryPaise: number;
  };
}
