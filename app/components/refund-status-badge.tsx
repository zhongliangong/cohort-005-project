import { RefundRequestStatus } from "~/db/schema";
import { cn } from "~/lib/utils";

const BADGES: Record<RefundRequestStatus, { label: string; className: string }> =
  {
    [RefundRequestStatus.Requested]: {
      label: "Under review",
      className:
        "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
    },
    [RefundRequestStatus.Approved]: {
      label: "Approved",
      className:
        "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
    },
    [RefundRequestStatus.Declined]: {
      label: "Declined",
      className: "bg-muted text-muted-foreground",
    },
  };

export function RefundStatusBadge({ status }: { status: RefundRequestStatus }) {
  const { label, className } = BADGES[status];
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
