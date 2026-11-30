export const DELIVERY_DISTANCE_BAND_KM = 5;
export const DELIVERY_DISTANCE_BAND_FEE = 600;
export const DEFAULT_ACCESSIBILITY_SURCHARGE = 100;

const toFiniteNonNegativeNumber = (value) => {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
};

export const calculateDistanceBandDeliveryFee = (distanceMetres) => {
  const metres = toFiniteNonNegativeNumber(distanceMetres);
  if (metres == null) return null;

  // A confirmed pin at the fulfilment centre still occupies the first 5 km band.
  const distanceKm = metres / 1000;
  const bands = Math.max(1, Math.ceil(distanceKm / DELIVERY_DISTANCE_BAND_KM));
  return bands * DELIVERY_DISTANCE_BAND_FEE;
};

export const calculateAccessibilitySurcharge = ({
  requested = false,
  fulfillmentType = "delivery",
  configuredAmount = DEFAULT_ACCESSIBILITY_SURCHARGE,
} = {}) => {
  if (fulfillmentType !== "delivery" || requested !== true) return 0;
  const amount = toFiniteNonNegativeNumber(configuredAmount);
  return amount == null ? DEFAULT_ACCESSIBILITY_SURCHARGE : Math.round(amount);
};
