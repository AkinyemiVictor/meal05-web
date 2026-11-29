"use client";

import "leaflet/dist/leaflet.css";

import { IconCurrentLocation, IconMapPin, IconSearch, IconX } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  LOCATION_EVENT,
  createResolvedLocationPreference,
  dismissLocationPrompt,
  hasDismissedLocationPrompt,
  hasValidLocationPreference,
  isReliableLocationAccuracy,
  persistLocationPreference,
  readStoredLocationPreference,
  requestCurrentLocationPreference,
} from "@/lib/location-preferences";
import styles from "./location-picker.module.css";

const HUB = { lat: 7.342134, lng: 3.847802 };
const LOW_ACCURACY_METRES = 1000;

const formatAccuracy = (metres) =>
  metres >= 1000 ? `+/- ${(metres / 1000).toFixed(1)} km` : `+/- ${Math.round(metres)} m`;

const geocode = async (body) => {
  const response = await fetch("/api/location/geocode", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Address search failed.");
  return data.results || [];
};

export default function LocationPicker({
  landing = false,
  autoOpen = false,
  hideTrigger = false,
  initialOpen = false,
  pageMode = false,
  firstShoppingPrompt = false,
}) {
  const [open, setOpen] = useState(initialOpen);
  const [selectionMode, setSelectionMode] = useState(pageMode ? "manual" : "choice");
  const [showFirstShoppingPrompt, setShowFirstShoppingPrompt] = useState(false);
  const [preference, setPreference] = useState(null);
  const [areas, setAreas] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [serviceable, setServiceable] = useState(null);
  const [address, setAddress] = useState("");
  const [point, setPoint] = useState(null);
  const [gpsConfirmation, setGpsConfirmation] = useState(null);

  const mapNode = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const accuracyCircle = useRef(null);
  const leaflet = useRef(null);
  const pointRef = useRef(null);
  const searchInput = useRef(null);
  const isDialogOpen = pageMode || open;
  const showManualControls = selectionMode === "manual";

  const closePicker = useCallback(() => {
    if (!pageMode) setOpen(false);
  }, [pageMode]);

  const selectPoint = useCallback(async (location, provider = "openstreetmap", reverse = false, accuracy = null) => {
    const latitude = Number(location.lat);
    const longitude = Number(location.lng);
    const numericAccuracy = Number.isFinite(Number(accuracy)) ? Math.max(0, Number(accuracy)) : null;
    const reliable = isReliableLocationAccuracy(numericAccuracy, LOW_ACCURACY_METRES);
    const nextPoint = { latitude, longitude, provider, accuracy: numericAccuracy, reliable };

    setPoint(nextPoint);
    pointRef.current = nextPoint;
    setGpsConfirmation(null);
    setServiceable(null);
    marker.current?.setLatLng([latitude, longitude]);
    map.current?.panTo([latitude, longitude]);

    accuracyCircle.current?.remove();
    accuracyCircle.current = null;
    if (numericAccuracy && leaflet.current && map.current) {
      accuracyCircle.current = leaflet.current
        .circle([latitude, longitude], {
          radius: numericAccuracy,
          color: "#1787e8",
          weight: 1,
          fillColor: "#4aa3f0",
          fillOpacity: 0.12,
        })
        .addTo(map.current);
      if (numericAccuracy > 500) {
        map.current.fitBounds(accuracyCircle.current.getBounds(), { padding: [22, 22], maxZoom: 14 });
      }
    }

    if (reverse) {
      try {
        const [result] = await geocode({ mode: "reverse", latitude, longitude });
        if (result?.label) setAddress(result.label);
      } catch {}
    }
  }, []);

  const checkServiceability = useCallback(async (candidatePoint, formattedAddress) => {
    const response = await fetch("/api/location/serviceability", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...candidatePoint, formattedAddress, provider: candidatePoint.provider }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Location check failed.");
    setServiceable(Boolean(data.serviceable));
    return data;
  }, []);

  const saveConfirmedLocation = useCallback((data, candidatePoint, resolvedAddress, preferResolvedAddress = false) => {
    const confirmedAddress = preferResolvedAddress
      ? resolvedAddress || data.zone?.name
      : preference?.pendingAddress?.label || resolvedAddress || data.zone?.name;
    const next = createResolvedLocationPreference({
      coordinates: data.coordinates || candidatePoint,
      zone: data.zone,
      address: confirmedAddress,
      provider: data.provider || candidatePoint.provider,
    });
    if (!next) throw new Error("We could not save this location. Please try again.");
    persistLocationPreference(next);
    setPreference(next);
    return next;
  }, [preference]);

  useEffect(() => {
    const sync = (event) => {
      setPreference(event?.detail?.preference ?? readStoredLocationPreference());
    };

    sync();
    window.addEventListener(LOCATION_EVENT, sync);
    return () => window.removeEventListener(LOCATION_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!isDialogOpen) return;
    const latitude = Number(preference?.coords?.latitude);
    const longitude = Number(preference?.coords?.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;

    const restoredPoint = {
      latitude,
      longitude,
      provider: preference?.provider || "saved",
      accuracy: null,
      reliable: true,
    };
    pointRef.current = restoredPoint;
    setPoint(restoredPoint);
    setAddress((current) =>
      preference?.requiresAddressConfirmation
        ? preference?.pendingAddress?.label || current
        : current || preference?.line || preference?.mapLabel || ""
    );
    marker.current?.setLatLng([latitude, longitude]);
    map.current?.panTo([latitude, longitude]);
  }, [isDialogOpen, preference]);

  useEffect(() => {
    if (autoOpen && !pageMode && !readStoredLocationPreference()) {
      setSelectionMode("choice");
      setOpen(true);
    }
  }, [autoOpen, pageMode]);

  useEffect(() => {
    if (!firstShoppingPrompt || pageMode || hasValidLocationPreference() || hasDismissedLocationPrompt()) return;
    setShowFirstShoppingPrompt(true);
  }, [firstShoppingPrompt, pageMode]);

  useEffect(() => {
    if (!showManualControls) return;
    fetch("/api/location/serviceability")
      .then((response) => response.json())
      .then((data) => setAreas((data.areas || []).slice(0, 8)))
      .catch(() => {});
  }, [showManualControls]);

  useEffect(() => {
    if (!showManualControls || !mapNode.current) return undefined;

    let cancelled = false;
    import("leaflet")
      .then((module) => {
        if (cancelled || !mapNode.current) return;
        const L = module.default || module;
        leaflet.current = L;
        map.current = L.map(mapNode.current, { center: HUB, zoom: 13 });
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(map.current);
        const icon = L.divIcon({
          className: "meal05-map-pin",
          html: '<span aria-hidden="true">&#9679;</span>',
          iconSize: [30, 30],
          iconAnchor: [15, 15],
        });
        const initialPoint = pointRef.current;
        const markerPosition = initialPoint ? [initialPoint.latitude, initialPoint.longitude] : HUB;
        marker.current = L.marker(markerPosition, { draggable: true, icon }).addTo(map.current);
        if (initialPoint) map.current.panTo(markerPosition);
        marker.current.on("dragend", () => selectPoint(marker.current.getLatLng(), "openstreetmap", true));
        map.current.on("click", (event) => selectPoint(event.latlng, "openstreetmap", true));
      })
      .catch(() => setMessage("The map could not load. You can still use device GPS."));

    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      marker.current = null;
      accuracyCircle.current = null;
      leaflet.current = null;
    };
  }, [selectPoint, showManualControls]);

  const beginManualSelection = (focusSearch = false) => {
    setGpsConfirmation(null);
    setSelectionMode("manual");
    setOpen(true);
    setServiceable(null);
    setMessage(
      focusSearch
        ? "Search for your address or landmark, then confirm the pin on the map."
        : "Move the pin to your entrance or meeting point, then confirm your location."
    );
    if (focusSearch) window.setTimeout(() => searchInput.current?.focus(), 150);
  };

  const handleGpsLocation = async () => {
    setOpen(true);
    setSelectionMode("gps");
    setBusy(true);
    setMessage("Finding your current location. Allow location access when asked.");
    setServiceable(null);
    setGpsConfirmation(null);
    try {
      const gps = await requestCurrentLocationPreference();
      const accuracy = Number(gps.accuracy || 0);
      const candidatePoint = {
        latitude: Number(gps.coords.latitude),
        longitude: Number(gps.coords.longitude),
        provider: "device",
        accuracy,
        reliable: isReliableLocationAccuracy(accuracy, LOW_ACCURACY_METRES),
      };

      setPoint(candidatePoint);
      pointRef.current = candidatePoint;
      if (!candidatePoint.reliable) {
        setAddress(`Approximate device location (${formatAccuracy(accuracy)})`);
        setMessage(`GPS accuracy is ${formatAccuracy(accuracy)}. Search for your area or choose the map to set an exact pin.`);
        return;
      }

      const [result] = await geocode({
        mode: "reverse",
        latitude: candidatePoint.latitude,
        longitude: candidatePoint.longitude,
      });
      if (!result?.label) {
        throw new Error("We found your location but could not identify the address. Search for it or choose the map instead.");
      }

      const resolvedAddress = result.label;
      setAddress(resolvedAddress);
      setMessage("Checking whether we can deliver to this location...");
      const data = await checkServiceability(candidatePoint, resolvedAddress);
      if (!data.serviceable) {
        setMessage("This location is outside our current delivery area. You can choose another location or select pickup at checkout.");
        return;
      }

      const next = saveConfirmedLocation(data, candidatePoint, resolvedAddress, true);
      setGpsConfirmation({ address: next.line, zone: data.zone?.name || "Delivery area confirmed" });
      const distance = Number(data.zone?.distanceMetres || 0) / 1000;
      const distanceLabel = Number.isFinite(distance) && distance > 0 ? ` (${distance.toFixed(1)} km from our hub)` : "";
      setMessage(`Location confirmed in ${data.zone.name}${distanceLabel}.`);
    } catch (error) {
      setServiceable(false);
      setMessage(error?.message || "We couldn't confirm your device location. Try searching or choosing the map.");
    } finally {
      setBusy(false);
    }
  };

  const searchAddress = async (requestedAddress = "") => {
    const query = typeof requestedAddress === "string" && requestedAddress ? requestedAddress : address;
    if (!query.trim()) return;

    setBusy(true);
    setMessage("");
    try {
      const [result] = await geocode({ mode: "search", query });
      if (!result) throw new Error("We could not find that place. Try a nearby estate or landmark.");
      setAddress(result.label || query);
      await selectPoint({ lat: result.latitude, lng: result.longitude }, "photon");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  };

  const openFromPrompt = (nextStep) => {
    setShowFirstShoppingPrompt(false);
    if (nextStep === "gps") {
      void handleGpsLocation();
      return;
    }
    beginManualSelection(nextStep === "search");
  };

  const skipFirstShoppingPrompt = () => {
    dismissLocationPrompt();
    setShowFirstShoppingPrompt(false);
  };

  const confirm = async () => {
    if (!point) {
      setMessage("Search for your address or place the map pin first.");
      return;
    }
    if (point.reliable === false) {
      setMessage("This device reading is too imprecise. Search your area or tap the map to set an exact pin.");
      return;
    }

    setBusy(true);
    setMessage("");
    try {
      const data = await checkServiceability(point, address);
      if (data.serviceable) {
        const next = saveConfirmedLocation(data, point, address);
        const distance = Number(data.zone?.distanceMetres || 0) / 1000;
        const distanceLabel = Number.isFinite(distance) && distance > 0 ? ` (${distance.toFixed(1)} km from our hub)` : "";
        setAddress(next.line);
        setMessage(`Location secured in ${data.zone.name}${distanceLabel}. Your delivery fee will be shown at checkout.`);
        if (!pageMode) window.setTimeout(() => setOpen(false), 650);
      } else {
        setMessage("This address is outside our current extended-delivery area. You can still choose pickup at checkout.");
      }
    } catch (error) {
      setMessage(error.message);
      setServiceable(false);
    } finally {
      setBusy(false);
    }
  };

  const label = preference?.serviceable ? preference.line || preference.zone?.name : "Select location";
  const triggerLabel = label?.length > 24 ? `${label.slice(0, 24)}...` : label;
  const showGpsRecovery = selectionMode === "gps" && !busy && !gpsConfirmation;

  const choicePanel = (
    <div className={styles.choicePanel}>
      {preference?.serviceable ? (
        <div className={styles.savedLocation}>
          <IconMapPin size={18} />
          <span><b>Current delivery location</b><small>{preference.line || preference.zone?.name}</small></span>
        </div>
      ) : null}
      <p className={styles.choiceIntro}>Choose the easiest way to set the exact place for your delivery.</p>
      <div className={styles.choiceActions}>
        <button type="button" className={`${styles.choiceAction} ${styles.choiceActionGps}`} onClick={handleGpsLocation} disabled={busy}>
          <span><IconCurrentLocation size={21} /></span>
          <div><strong>Use my current location</strong><small>Fastest option — we will check delivery availability</small></div>
        </button>
        <button type="button" className={`${styles.choiceAction} ${styles.choiceActionSearch}`} onClick={() => beginManualSelection(true)}>
          <span><IconSearch size={21} /></span>
          <div><strong>Search for an address</strong><small>Find an estate, street or landmark</small></div>
        </button>
        <button type="button" className={`${styles.choiceAction} ${styles.choiceActionMap}`} onClick={() => beginManualSelection(false)}>
          <span><IconMapPin size={21} /></span>
          <div><strong>Choose on the map</strong><small>Place the pin at your entrance or meeting point</small></div>
        </button>
      </div>
    </div>
  );

  const gpsPanel = (
    <div className={styles.gpsPanel} aria-live="polite">
      <span className={styles.gpsPanelIcon}><IconCurrentLocation size={25} /></span>
      <h3>{busy ? "Finding your location" : gpsConfirmation ? "Location confirmed" : "Use your current location"}</h3>
      {busy ? <p>We are checking your GPS accuracy, address and delivery availability.</p> : null}
      {gpsConfirmation ? (
        <div className={styles.gpsConfirmation}>
          <span>Delivery location</span>
          <strong>{gpsConfirmation.address}</strong>
          <small>{gpsConfirmation.zone} · Available for delivery</small>
        </div>
      ) : null}
      {showGpsRecovery ? (
        <div className={styles.gpsRecovery}>
          <p>{message}</p>
          <button type="button" onClick={() => beginManualSelection(true)}>Search for an address</button>
          <button type="button" onClick={() => beginManualSelection(false)}>Choose on the map</button>
        </div>
      ) : null}
      {gpsConfirmation && !pageMode ? (
        <button type="button" className={styles.gpsContinue} onClick={closePicker}>Continue shopping</button>
      ) : null}
      {gpsConfirmation ? <button type="button" className={styles.gpsChange} onClick={() => beginManualSelection(false)}>Change location</button> : null}
    </div>
  );

  const manualPanel = (
    <>
      <div className={styles.body}>
        <div className={styles.controls}>
          <ol className={styles.steps} aria-label="How to choose your location">
            <li>Search for your address or landmark.</li>
            <li>Or move the map pin to your location.</li>
            <li>Confirm your selected location.</li>
          </ol>
          <button type="button" className={styles.gps} disabled={busy} onClick={handleGpsLocation}>
            <span><IconCurrentLocation size={21} /></span>
            <div><strong>Use my current location</strong><small>Automatically confirm a serviceable GPS location</small></div>
          </button>
          <div className={styles.or}><span>or search manually</span></div>
          <label className={styles.searchLabel}>
            <span>Area, estate or landmark</span>
            <div className={styles.search}>
              <IconSearch size={18} />
              <input
                ref={searchInput}
                type="search"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") searchAddress(); }}
                placeholder="e.g. Elebu or Oluyole Estate"
              />
              <button type="button" onClick={() => searchAddress()} disabled={busy}>Search</button>
            </div>
          </label>
          <div className={styles.popular}>
            <span>Popular nearby areas</span>
            <div className={styles.areas}>
              {areas.map((area) => (
                <button type="button" key={area.id} onClick={() => { setAddress(area.name); searchAddress(area.name); }}>{area.name}</button>
              ))}
            </div>
          </div>
          <div className={`${styles.selection} ${point ? styles.selectionActive : ""} ${point?.reliable === false ? styles.selectionWarning : ""}`}>
            <IconMapPin size={18} />
            <div>
              <small>{point?.reliable === false ? `Low accuracy ${formatAccuracy(point.accuracy)}` : point ? "Selected location" : "No pin selected yet"}</small>
              <strong>{point ? address || `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}` : "Search, or tap the map"}</strong>
            </div>
          </div>
        </div>
        <div className={styles.mapPanel}>
          <div className={styles.mapTop}>
            <span><b>Set the exact pin</b><small>The pin helps us find your exact entrance</small></span>
            {point ? <em>{point.reliable === false ? "Approximate" : "Pin selected"}</em> : null}
          </div>
          <div ref={mapNode} className={styles.map} />
          <p className={styles.hint}><IconMapPin size={15} /> Tap or drag the pin to your entrance.</p>
        </div>
      </div>
      <footer className={styles.footer}>
        <p><b>Exact delivery pin</b><span>Secure the entrance or meeting point for your order.</span></p>
        <button type="button" className={styles.confirm} disabled={busy || !point || point.reliable === false || serviceable === true} onClick={confirm}>
          {busy ? "Securing location..." : point?.reliable === false ? "Set a more accurate pin" : serviceable ? "Location secured" : "Secure location"}
        </button>
      </footer>
    </>
  );

  const dialog = (
    <section className={`${styles.dialog} ${pageMode ? styles.pageDialog : ""}`} role={pageMode ? "region" : "dialog"} aria-modal={pageMode ? undefined : "true"} aria-labelledby="location-title">
      <header className={`${styles.head} ${pageMode ? styles.pageHead : ""}`}>
        {!pageMode ? <span className={styles.headIcon}><IconMapPin size={22} /></span> : null}
        <div>
          <span className={styles.eyebrow}>Delivery location</span>
          <h2 id="location-title">{pageMode ? "Delivery location" : "Where should we deliver?"}</h2>
          {!pageMode ? <p>{selectionMode === "manual" ? "Set the delivery pin in three simple steps." : "Set a location now, or change it whenever you need to."}</p> : null}
        </div>
        {!pageMode ? <button type="button" className={styles.close} onClick={closePicker} aria-label="Close location picker"><IconX size={20} /></button> : null}
      </header>
      {selectionMode === "manual" ? manualPanel : selectionMode === "gps" ? gpsPanel : choicePanel}
      {message && selectionMode !== "gps" ? <div className={`${styles.result} ${serviceable ? styles.success : ""}`}>{message}</div> : null}
    </section>
  );

  const promptAction = (mode, title, description, Icon) => (
    <button type="button" onClick={() => openFromPrompt(mode)}>
      <span><Icon size={21} /></span>
      <div><strong>{title}</strong><small>{description}</small></div>
    </button>
  );

  const firstShoppingPromptDialog = (
    <section className={styles.firstPrompt} role="dialog" aria-modal="true" aria-labelledby="first-location-prompt-title">
      <span className={styles.firstPromptIcon}><IconMapPin size={25} /></span>
      <span className={styles.eyebrow}>Delivery location</span>
      <h2 id="first-location-prompt-title">WHERE SHOULD WE DELIVER YOUR ORDER?</h2>
      <p>Choose a location for accurate availability. You can keep browsing if you prefer to do this later.</p>
      <div className={styles.firstPromptActions}>
        {promptAction("gps", "Use my current location", "Fastest setup with your device GPS", IconCurrentLocation)}
        {promptAction("search", "Search for an address", "Find an estate, street or landmark", IconSearch)}
        {promptAction("manual", "Choose on the map", "Place the pin at your entrance", IconMapPin)}
      </div>
      <button type="button" className={styles.notNow} onClick={skipFirstShoppingPrompt}>Continue browsing</button>
    </section>
  );

  return (
    <>
      {!hideTrigger ? (
        <button type="button" className={`${styles.trigger} ${landing ? styles.triggerLanding : ""}`} onClick={() => { setSelectionMode("choice"); setOpen(true); }}>
          <IconMapPin size={17} /><span>{triggerLabel}</span>
        </button>
      ) : null}
      {pageMode
        ? dialog
        : open && typeof document !== "undefined"
          ? createPortal(<div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>{dialog}</div>, document.body)
          : null}
      {showFirstShoppingPrompt && typeof document !== "undefined"
        ? createPortal(<div className={styles.backdrop} role="presentation">{firstShoppingPromptDialog}</div>, document.body)
        : null}
    </>
  );
}
