export interface HandoverProof {
  id: string;
  kind: "delivery" | "counter";
  revision: number;
  uploadedBy: string;
  createdAt: string;
  linkedAt: string | null;
  url: string;
}
