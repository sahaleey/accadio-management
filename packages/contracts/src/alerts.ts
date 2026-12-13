export type AlertKind =
  "ready" | "design" | "revision" | "overdue" | "failed" | "cash";
export interface OrderAlert {
  id: string;
  orderId: string;
  number: string;
  revision: number;
  kind: AlertKind;
  message: string;
  branch: string;
  dueAt: string | null;
  href: string;
  acknowledgedAt: string | null;
}
export interface AlertInbox {
  alerts: OrderAlert[];
  unread: number;
  total: number;
  page: number;
  readyUnreadIds: string[];
  generatedAt: string;
  today: string;
}
