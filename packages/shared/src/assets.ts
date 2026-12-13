/** Assets and inventory (requirement 42): equipment with QR tags, loans, maintenance, consumable stock and alerts. */
import { z } from 'zod';

export const ASSET_CATEGORIES = ['computer', 'projector', 'lab_equipment', 'tool', 'furniture', 'book', 'vehicle', 'other'] as const;
export const ASSET_STATUSES = ['in_service', 'on_loan', 'in_repair', 'retired', 'lost'] as const;
export const ASSET_EVENT_KINDS = ['maintenance', 'repair', 'inspection', 'note'] as const;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const AssetInput = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(ASSET_CATEGORIES),
  serialNumber: z.string().trim().max(80).nullable().default(null),
  campusId: z.string().uuid(),
  roomId: z.string().uuid().nullable().default(null),
  location: z.string().trim().max(200).nullable().default(null),
  custodianUserId: z.string().uuid().nullable().default(null),
  purchaseDate: day.nullable().default(null),
  purchasePriceCents: z.number().int().min(0).max(100_000_000).nullable().default(null),
  warrantyUntil: day.nullable().default(null),
  maintenanceEveryMonths: z.number().int().min(1).max(60).nullable().default(null),
  notes: z.string().trim().max(1000).nullable().default(null),
});
export type AssetInputT = z.infer<typeof AssetInput>;
export const AssetStatusInput = z.object({ status: z.enum(['in_service', 'in_repair', 'retired', 'lost']), note: z.string().trim().min(3).max(500) });
export const AssetEventInput = z.object({
  kind: z.enum(ASSET_EVENT_KINDS),
  on: day,
  note: z.string().trim().min(3).max(1000),
  costCents: z.number().int().min(0).max(10_000_000).nullable().default(null),
  vendor: z.string().trim().max(120).nullable().default(null),
});
export const LoanInput = z.object({
  borrowerUserId: z.string().uuid().nullable().default(null),
  borrowerStudentId: z.string().uuid().nullable().default(null),
  borrowerName: z.string().trim().max(120).nullable().default(null),
  dueOn: day,
  conditionOut: z.string().trim().max(300).default(''),
}).refine((x) => x.borrowerUserId || x.borrowerStudentId || x.borrowerName, { message: 'Say who borrows it' });
export const ReturnInput = z.object({ conditionIn: z.string().trim().max(300).default(''), damaged: z.boolean().default(false) });

export const StockItemInput = z.object({
  name: z.string().trim().min(1).max(120),
  sku: z.string().trim().max(40).nullable().default(null),
  unit: z.string().trim().min(1).max(20),
  campusId: z.string().uuid(),
  reorderLevel: z.number().int().min(0).max(1_000_000),
});
export const StockMovementInput = z.object({
  kind: z.enum(['in', 'out', 'adjust']),
  /** Positive for in/out; for adjust, the counted quantity on hand. */
  quantity: z.number().int().min(0).max(1_000_000),
  reason: z.string().trim().min(2).max(300),
  unitCostCents: z.number().int().min(0).max(10_000_000).nullable().default(null),
});

export interface AssetRow {
  id: string; tag: string; name: string; category: (typeof ASSET_CATEGORIES)[number]; serialNumber: string | null;
  campusId: string; campusName: string; roomId: string | null; roomName: string | null; location: string | null;
  custodianUserId: string | null; custodianName: string | null; status: (typeof ASSET_STATUSES)[number];
  purchaseDate: string | null; purchasePriceCents: number | null; warrantyUntil: string | null;
  maintenanceEveryMonths: number | null; nextMaintenance: string | null; notes: string | null;
  openLoan: { id: string; borrower: string; dueOn: string; overdue: boolean } | null;
}
export interface InventoryAlert {
  kind: 'loan_overdue' | 'warranty_expiring' | 'maintenance_due' | 'low_stock';
  refId: string; label: string; date: string | null; detail: string;
}
