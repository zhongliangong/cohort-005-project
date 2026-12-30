import { RefundRequestStatus, RefundStatus } from "~/db/schema";
import { cn } from "~/lib/utils";

const AMBER =
  "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300";
const GREEN =
  "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400";

type Badge = { label: string; className: string };

const REFUND_BADGES: Record<RefundStatus, Badge> = {
  [RefundStatus.Pending]: { label: "Refund pending", className: AMBER },
  [RefundStatus.Issued]: { label: "Refunded", className: GREEN },
  [RefundStatus.Failed]: {
    label: "Refund failed",
    className: "bg-destructive/10 text-destructive",
  },
};

function getBadge(
  status: RefundRequestStatus,
  refundStatus: RefundStatus | null
): Badge {
  switch (status) {
    case RefundRequestStatus.Requested:
      return { label: "Under review", className: AMBER };
    case RefundRequestStatus.Declined:
      return { label: "Declined", className: "bg-muted text-muted-foreground" };
    case RefundRequestStatus.Approved:
      return REFUND_BADGES[refundStatus ?? RefundStatus.Pending];
  }
}

/** Once a Refund Request is approved, what matters is where the money is. */
export function RefundStatusBadge({
  status,
  refundStatus,
}: {
  status: RefundRequestStatus;
  refundStatus: RefundStatus | null;
}) {
  const { label, className } = getBadge(status, refundStatus);
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium",
        className
      )}
    >
      {label}
    </span>
  );
}
