"use client";

import { notFound, useParams, useRouter } from "next/navigation";
import { useEffect } from "react";

import {
  clearPendingCheckoutPayment,
  clearStoredCart,
  clearStoredPromo,
} from "@/lib/checkout";
import { clearManualTransferConfirmation } from "@/lib/payments/manual-transfer-confirmation-storage";

const OPAY_CODE = "opay_transfer";

export default function ManualTransferConfirmationPage() {
  const params = useParams();
  const router = useRouter();
  const providerCode = String(params?.providerCode || "");
  if (providerCode !== OPAY_CODE) notFound();

  useEffect(() => {
    // This route previously collected the sender's bank details. That
    // reconciliation form is disabled for now; keep the transfer pending for
    // staff verification rather than pretending it has been submitted.
    clearStoredCart();
    clearStoredPromo();
    clearPendingCheckoutPayment();
    clearManualTransferConfirmation();
    router.replace("/account/orders?payment=pending");
  }, [router]);

  return (
    <main className="checkout-transfer-confirm-page">
      <p className="checkout-transfer-confirm-page__loading" role="status">
        Your transfer is awaiting verification. Opening your orders...
      </p>
    </main>
  );
}
