import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { formatPrice } from "~/lib/utils";

export function RefundRequestForm({
  purchaseId,
  amountPaid,
}: {
  purchaseId: number;
  amountPaid: number;
}) {
  const fetcher = useFetcher<{ errors?: Record<string, string> }>();
  const [isFormOpen, setIsFormOpen] = useState(false);
  const isSubmitting = fetcher.state !== "idle";

  useEffect(() => {
    const firstError = Object.values(fetcher.data?.errors ?? {})[0];
    if (fetcher.state === "idle" && firstError) {
      toast.error(firstError);
    }
  }, [fetcher.state, fetcher.data]);

  if (!isFormOpen) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="w-full text-muted-foreground"
        onClick={() => setIsFormOpen(true)}
      >
        Request a refund
      </Button>
    );
  }

  return (
    <div>
      <p className="mb-2 text-sm font-medium">Request a refund</p>
      <p className="mb-3 text-xs text-muted-foreground">
        Our team reviews every Refund Request. If yours is approved, we will
        send {formatPrice(amountPaid)} back to the card you paid with. You can
        only ask once for each purchase.
      </p>
      <fetcher.Form
        method="post"
        action={`/purchases/${purchaseId}/refund-request`}
        className="space-y-2"
      >
        <Textarea
          name="reason"
          rows={3}
          required
          aria-label="Why do you want a refund?"
          placeholder="What went wrong?"
        />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={isSubmitting}>
            {isSubmitting ? "Sending..." : "Send Refund Request"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setIsFormOpen(false)}
          >
            Never mind
          </Button>
        </div>
      </fetcher.Form>
    </div>
  );
}
