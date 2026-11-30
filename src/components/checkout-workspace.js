"use client";

import { useState } from "react";

import CheckoutForm from "@/components/checkout-form";
import CheckoutSummary from "@/components/checkout-summary";

export default function CheckoutWorkspace({
  deliverySettings,
  deliveryCity,
  dispatchOptionId,
  dispatchOptions,
  deliveryLocation,
  fulfillmentType,
  onFulfillmentChange,
  firstOrderDeliveryPromo = false,
  pickupLocations,
  pickupLocationId,
  onPickupLocationChange,
  onCityChange,
  onDispatchChange,
}) {
  const [isProcessing, setIsProcessing] = useState(false);
  const [validationIssues, setValidationIssues] = useState([]);
  const [accessibilitySurchargeRequested, setAccessibilitySurchargeRequested] = useState(false);

  return (
    <div className="checkout-grid">
      <CheckoutForm
        deliverySettings={deliverySettings}
        selectedDispatchOptionId={dispatchOptionId}
        dispatchOptions={dispatchOptions}
        deliveryLocation={deliveryLocation}
        fulfillmentType={fulfillmentType}
        onFulfillmentChange={onFulfillmentChange}
        pickupLocations={pickupLocations}
        pickupLocationId={pickupLocationId}
        onPickupLocationChange={onPickupLocationChange}
        onCityChange={onCityChange}
        onDispatchChange={onDispatchChange}
        firstOrderDeliveryPromo={firstOrderDeliveryPromo}
        onProcessingChange={setIsProcessing}
        onValidationIssuesChange={setValidationIssues}
        onAccessibilitySurchargeChange={setAccessibilitySurchargeRequested}
      />
      <CheckoutSummary
        deliverySettings={deliverySettings}
        deliveryCity={deliveryCity}
        selectedDispatchOptionId={dispatchOptionId}
        dispatchOptions={dispatchOptions}
        deliveryLocation={deliveryLocation}
        fulfillmentType={fulfillmentType}
        firstOrderDeliveryPromo={firstOrderDeliveryPromo}
        accessibilitySurchargeRequested={accessibilitySurchargeRequested}
        isProcessing={isProcessing}
        submitFormId="checkout-order-form"
        validationIssues={validationIssues}
      />
    </div>
  );
}
